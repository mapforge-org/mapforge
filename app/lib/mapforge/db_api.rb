require "net/http"

module Mapforge
  # Client for two DB APIs: OpenBoards gives the arrival and departure boards, OpenStation the
  # station lookup. The credentials come from an application at developers.deutschebahn.com. That
  # application needs a subscription to the "OpenBoards" and the "OpenStation" products.
  class DbApi
    BOARDS_URL = "https://apis.deutschebahn.com/db-api-marketplace/apis/open-boards/v1"
    STATIONS_URL = "https://apis.deutschebahn.com/db-api-marketplace/apis/open-station/v1"
    # The app runs in UTC, but every time belongs to a German platform display
    ZONE = ActiveSupport::TimeZone["Europe/Berlin"]

    class Error < StandardError; end

    def initialize(client_id: ENV["DB_CLIENT_ID"], api_key: ENV["DB_API_KEY"])
      raise Error, "DB_CLIENT_ID and DB_API_KEY must be set" if client_id.blank? || api_key.blank?
      @headers = { "DB-Client-Id" => client_id, "DB-Api-Key" => api_key }
    end

    # Returns the stops of one station between from and to, keyed by journey and station. Every stop
    # has its planned and its best known times. Arrival and departure are two boards with two ids,
    # the journey id is what they share.
    def stops(eva, from, to, line: nil)
      body = { stopPlaceOrStation: { evaNumbers: [ eva ], boardConfigurations: [ "NONE" ] },
               timeWindow: { timeStart: from.iso8601, timeEnd: to.iso8601 },
               maxEntriesPerTransportType: 50, maxViaStops: 0, noCancellations: true, languages: [ "deu" ] }
      stops = {}
      board("arrivals", body, line)["arrivals"].each do |entry|
        stop_of(stops, entry).merge!(arrival: at(entry["time"]), planned_arrival: at(entry["timeSchedule"]))
      end
      departures = board("departures", body, line)
      names = departures["stopPlaces"].to_h { |place| [ place["evaNumber"], place.dig("localizedNames", 0, "name") ] }
      departures["departures"].each do |entry|
        journey = entry["journeyInfo"]
        terminus = (journey["differingDestination"] || journey["destination"])["evaNumber"]
        stop_of(stops, entry).merge!(departure: at(entry["time"]), planned: at(entry["timeSchedule"]),
                                     destination: names[terminus])
      end
      stops.each_value { |stop| stop[:planned] ||= stop[:planned_arrival] }
      stops
    end

    # DB uses two ids. An EVA number (7 digits, "80" for Germany) names a tariff point, and the
    # boards use it as the key. A DS100 code (2-5 letters, Regelwerk 100) names an operating point,
    # so junctions and depots have one too. Neither id implies the other: Berlin Hbf is one EVA
    # across BL, BLS and BHBF, and a bus stop has no code. OSM tags them uic_ref and railway:ref.

    # Returns the eva number of a station, or nil. OpenStation only searches names, so the DS100
    # code picks among the hits, and the name decides when no hit has that code. The search is a
    # substring match, and OSM and DB disagree on brackets ("Neunkirchen (a Sand)" against
    # "Neunkirchen a Sand"), so the search text is the longest word of the name.
    # ponytail: a word with more than 100 hits misses the station, follow the Link header if that happens
    def eva(name, ds100: nil)
      word = name.scan(/[[:alnum:]]+/).max_by(&:length)
      query = URI.encode_www_form(stopPlaceName: word, limit: 100)
      places = Nokogiri::XML(request(STATIONS_URL, "netex?#{query}")).remove_namespaces!.xpath("//StopPlace")
      place = (ds100 && places.find { |p| key_of(p, "RIL").to_s.casecmp?(ds100) }) ||
              places.find { |p| normalize(p.at_xpath("Name")&.text.to_s) == normalize(name) }
      key_of(place, "EVA") if place
    end

    private

    def normalize(name)
      name.downcase.gsub(/[^[:alnum:]]/, "")
    end

    def key_of(place, key)
      place.at_xpath("keyList/KeyValue[Key='#{key}']/Value")&.text
    end

    def stop_of(stops, entry)
      stops["#{entry['journeyId']}@#{entry['evaNumber']}"] ||= { trip: entry["journeyId"], eva: entry["evaNumber"] }
    end

    def at(stamp)
      ZONE.iso8601(stamp) if stamp
    end

    # Returns one board, its entries cut down to the line
    def board(kind, body, line)
      response = JSON.parse(request(BOARDS_URL, kind, body))
      entries = response[kind]
      # ponytail: a station with more than 50 trains of one type in the window loses the latest ones,
      # a shorter window or a transportTypes filter fixes it
      truncated = response.dig("meta", "truncatedTransportTypes")
      Rails.logger.warn "  #{kind} cut at 50 entries for #{truncated.join(', ')}" if truncated.present?
      kept = line ? entries.select { |entry| entry.dig("transport", "line", "name") == line } : entries
      Rails.logger.debug do
        seen = entries.map { |entry| entry.dig("transport", "line", "name") || "unnamed" }.tally
        "  kept #{kept.size} of #{entries.size} #{kind}#{" of line #{line}" if line}, lines seen: #{seen}"
      end
      response.merge(kind => kept)
    end

    def request(base, path, body = nil)
      uri = URI("#{base}/#{path}")
      response = Net::HTTP.start(uri.host, uri.port, use_ssl: true, open_timeout: 5, read_timeout: 15) do |http|
        # No Accept header: the gateway answers 406 to the media types the OpenAPI spec declares
        if body
          http.post(uri.request_uri, body.to_json, @headers.merge("Content-Type" => "application/json"))
        else
          http.get(uri.request_uri, @headers)
        end
      end
      return response.body if response.is_a?(Net::HTTPSuccess)
      raise Error, "#{body ? 'POST' : 'GET'} #{path} returned #{response.code}: #{response.body.to_s.truncate(200)}"
    end
  end
end
