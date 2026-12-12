require "rails_helper"

RSpec.describe Mapforge::DbApi do
  let(:client) { described_class.new(client_id: "id", api_key: "key") }
  let(:from) { Time.utc(2026, 8, 1, 17, 0) }

  let(:arrivals) do
    { "arrivals" => [ entry("arrival", journey: "journey-rb21", line: "RB21",
                            time: "2026-08-01T19:58:00+02:00", schedule: "2026-08-01T19:53:00+02:00") ],
      "stopPlaces" => [], "meta" => {} }
  end

  let(:departures) do
    { "departures" => [
        entry("departure", journey: "journey-rb21", line: "RB21",
              time: "2026-08-01T20:00:00+02:00", schedule: "2026-08-01T19:55:00+02:00"),
        entry("departure", journey: "journey-rb22", line: "RB22",
              time: "2026-08-01T19:40:00+02:00", schedule: "2026-08-01T19:40:00+02:00")
      ],
      "stopPlaces" => [ { "evaNumber" => "8004339",
                          "localizedNames" => [ { "language" => "deu", "name" => "Nürnberg Nordost" } ] } ],
      "meta" => {} }
  end

  def key = "journey-rb21@8001875"

  def entry(kind, journey:, line:, time:, schedule:, destination: "8004339")
    { "#{kind}Id" => "#{journey}-#{kind}", "journeyId" => journey, "evaNumber" => "8001875",
      "time" => time, "timeSchedule" => schedule, "timeType" => "PREVIEW",
      "transport" => { "type" => "REGIONAL_TRAIN", "category" => "RB", "line" => { "name" => line } },
      "journeyInfo" => { "destination" => { "evaNumber" => destination } } }
  end

  def stub_boards
    allow(client).to receive(:request).with(described_class::BOARDS_URL, "arrivals", anything) { arrivals.to_json }
    allow(client).to receive(:request).with(described_class::BOARDS_URL, "departures", anything) { departures.to_json }
  end

  describe "#stops" do
    before { stub_boards }

    it "joins arrival and departure of one journey and parses times in Europe/Berlin" do
      stop = client.stops("8001875", from, from + 2.hours, line: "RB21").fetch(key)

      expect(stop[:trip]).to eq("journey-rb21")
      expect(stop[:eva]).to eq("8001875")
      expect(stop[:arrival]).to eq(Time.utc(2026, 8, 1, 17, 58))
      expect(stop[:planned_arrival]).to eq(Time.utc(2026, 8, 1, 17, 53))
      expect(stop[:departure]).to eq(Time.utc(2026, 8, 1, 18, 0))
      expect(stop[:planned]).to eq(Time.utc(2026, 8, 1, 17, 55))
      expect(stop[:destination]).to eq("Nürnberg Nordost")
    end

    it "drops stops of other lines when a line is given" do
      expect(client.stops("8001875", from, from + 2.hours, line: "RB21").keys).to contain_exactly(key)
      expect(client.stops("8001875", from, from + 2.hours).keys.size).to eq(2)
    end

    it "takes the planned arrival as planned time of a train that ends here" do
      departures["departures"] = []
      stop = client.stops("8001875", from, from + 2.hours).fetch(key)

      expect(stop[:planned]).to eq(Time.utc(2026, 8, 1, 17, 53))
      expect(stop[:departure]).to be_nil
      expect(stop[:destination]).to be_nil
    end

    it "prefers a differing destination, the train ends early" do
      departures["departures"][0]["journeyInfo"]["differingDestination"] = { "evaNumber" => "8000284" }
      departures["stopPlaces"] << { "evaNumber" => "8000284", "localizedNames" => [ { "name" => "Nürnberg Hbf" } ] }

      expect(client.stops("8001875", from, from + 2.hours).fetch(key)[:destination]).to eq("Nürnberg Hbf")
    end

    it "asks for exactly the station and the window" do
      client.stops("8001875", from, from + 2.hours)

      expect(client).to have_received(:request).with(described_class::BOARDS_URL, "departures", hash_including(
        stopPlaceOrStation: { evaNumbers: [ "8001875" ], boardConfigurations: [ "NONE" ] },
        timeWindow: { timeStart: "2026-08-01T17:00:00Z", timeEnd: "2026-08-01T19:00:00Z" }))
    end
  end

  describe "#eva" do
    let(:netex) do
      <<~XML
        <PublicationDelivery xmlns="http://www.netex.org.uk/netex">
          <dataObjects><SiteFrame><stopPlaces>
            #{place('Neunkirchen a Sand Ort', '8070652', 'NNKO')}
            #{place('Neunkirchen a Sand', '8004310', 'NNKS')}
          </stopPlaces></SiteFrame></dataObjects>
        </PublicationDelivery>
      XML
    end

    def place(name, eva, ril)
      <<~XML
        <StopPlace id="dhid:#{eva}">
          <keyList>
            <KeyValue><Key>EVA</Key><Value>#{eva}</Value></KeyValue>
            <KeyValue><Key>RIL</Key><Value>#{ril}</Value></KeyValue>
          </keyList>
          <Name lang="de">#{name}</Name>
        </StopPlace>
      XML
    end

    before { allow(client).to receive(:request).and_return(netex) }

    it "searches the longest word of the name, the search is a substring match" do
      client.eva("Neunkirchen (a Sand)")
      expect(client).to have_received(:request)
        .with(described_class::STATIONS_URL, "netex?stopPlaceName=Neunkirchen&limit=100")
    end

    it "matches the OSM spelling of a station name against the DB one" do
      expect(client.eva("Neunkirchen (a Sand)")).to eq("8004310")
    end

    it "takes the hit with the DS100 code over the name" do
      expect(client.eva("Neunkirchen am Sand", ds100: "nnko")).to eq("8070652")
    end

    it "falls back to the name when no hit has the DS100 code" do
      expect(client.eva("Neunkirchen a Sand", ds100: "XYZ")).to eq("8004310")
    end

    it "refuses a station that only shares a word" do
      expect(client.eva("Neunkirchen")).to be_nil
    end
  end

  describe "#request" do
    let(:http) { instance_double(Net::HTTP) }

    def response(klass, code)
      klass.new("1.1", code, "OK").tap { |r| allow(r).to receive(:body).and_return(departures.to_json) }
    end

    before do
      allow(Net::HTTP).to receive(:start)
        .with("apis.deutschebahn.com", 443, use_ssl: true, open_timeout: 5, read_timeout: 15).and_yield(http)
    end

    it "posts the board request as json with the credentials in the headers" do
      allow(http).to receive(:post).and_return(response(Net::HTTPOK, "200"))

      client.send(:request, described_class::BOARDS_URL, "departures", { a: 1 })
      expect(http).to have_received(:post).with(
        "/db-api-marketplace/apis/open-boards/v1/departures", '{"a":1}',
        { "DB-Client-Id" => "id", "DB-Api-Key" => "key",
          "Content-Type" => "application/json" })
    end

    it "gets the station search with the credentials in the headers" do
      allow(http).to receive(:get).and_return(response(Net::HTTPOK, "200"))

      client.send(:request, described_class::STATIONS_URL, "netex?stopPlaceName=Forth")
      expect(http).to have_received(:get).with(
        "/db-api-marketplace/apis/open-station/v1/netex?stopPlaceName=Forth",
        { "DB-Client-Id" => "id", "DB-Api-Key" => "key" })
    end

    it "raises rather than parse anything but a success" do
      allow(http).to receive(:post).and_return(response(Net::HTTPNotFound, "404"))

      expect { client.send(:request, described_class::BOARDS_URL, "arrivals", {}) }
        .to raise_error(described_class::Error, /\APOST arrivals returned 404: \{/)
    end
  end

  it "refuses to build without credentials" do
    expect { described_class.new(client_id: nil, api_key: "key") }.to raise_error(described_class::Error)
  end
end
