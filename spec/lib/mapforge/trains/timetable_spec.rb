require "rails_helper"

RSpec.describe Mapforge::Trains::Timetable do
  let(:now) { Time.utc(2026, 8, 1, 12, 0) }
  let(:names) { { "8001875" => "Eschenau", "8003581" => "Lauf" } }
  let(:api) { instance_double(Mapforge::DbApi, stops: {}) }
  let(:timetable) { described_class.new(names, line: "RB21", api: api) }

  # One train calling at both stations: Eschenau 12:10-12:12, Lauf 12:30. DbApi fills the planned
  # times from the same board answer.
  def stop(trip:, eva:, departure: nil, arrival: nil, planned_arrival: arrival, planned: departure || arrival)
    { trip: trip, eva: eva, arrival: arrival, departure: departure, destination: "Gräfenberg",
      planned_arrival: planned_arrival, planned: planned }
  end

  def eschenau(arrival: now + 10.minutes, departure: now + 12.minutes)
    { "trip-1@8001875" => stop(trip: "trip-1", eva: "8001875", arrival: arrival, departure: departure,
                               planned_arrival: now + 10.minutes, planned: now + 12.minutes) }
  end

  def lauf = { "trip-1@8003581" => stop(trip: "trip-1", eva: "8003581", arrival: now + 30.minutes) }

  def stub_stops(eschenau_stops = eschenau, lauf_stops = lauf)
    allow(api).to receive(:stops).with("8001875", anything, anything, line: "RB21").and_return(eschenau_stops)
    allow(api).to receive(:stops).with("8003581", anything, anything, line: "RB21").and_return(lauf_stops)
  end

  describe "#refresh" do
    it "asks every station for the hour before and the hour ahead" do
      stub_stops
      timetable.refresh(now)

      expect(api).to have_received(:stops).with("8001875", now - 1.hour, now + 1.hour, line: "RB21")
      expect(api).to have_received(:stops).with("8003581", now - 1.hour, now + 1.hour, line: "RB21")
    end

    it "asks once a minute, not on every call" do
      stub_stops
      timetable.refresh(now)
      timetable.refresh(now + 5.seconds)
      expect(api).to have_received(:stops).twice # both stations, once

      timetable.refresh(now + 1.minute)
      expect(api).to have_received(:stops).exactly(4).times
    end

    it "moves the times of a stop it already knows and keeps the planned ones" do
      stub_stops
      timetable.refresh(now)
      stub_stops(eschenau(arrival: now + 15.minutes, departure: now + 16.minutes))
      timetable.refresh(now + 1.minute)

      moved = timetable.by_station.fetch("8001875").first
      expect(timetable.size).to eq(2)
      expect(moved[:arrival]).to eq(now + 15.minutes)
      expect(moved[:departure]).to eq(now + 16.minutes)
      expect(moved[:planned]).to eq(now + 12.minutes)
      expect(Mapforge::Trains::Tools.delay(moved)).to eq(5)
    end

    it "forgets stops more than two hours gone" do
      stub_stops({ "old@8001875" => stop(trip: "gone", eva: "8001875", departure: now - 90.minutes) }, {})
      timetable.refresh(now)
      expect(timetable.size).to eq(1)

      timetable.refresh(now + 1.hour)
      expect(timetable.size).to eq(0)
    end

    it "carries on when one station fails, and keeps what that station gave before" do
      stub_stops
      timetable.refresh(now)
      allow(api).to receive(:stops).with("8001875", anything, anything, line: "RB21")
                                   .and_raise(Mapforge::DbApi::Error, "POST departures returned 503")

      expect { timetable.refresh(now + 1.minute) }.not_to raise_error
      expect(timetable.size).to eq(2)
    end
  end

  describe "#trips" do
    it "groups the stops of one train across stations, in travel order" do
      stub_stops
      timetable.refresh(now)

      expect(timetable.trips.keys).to eq([ "trip-1" ])
      expect(timetable.trips.fetch("trip-1").map { |s| s[:eva] }).to eq([ "8001875", "8003581" ])
    end
  end

  describe "#next_time" do
    before { stub_stops }

    it "is the earliest stop still ahead" do
      timetable.refresh(now)

      expect(timetable.next_time(now)).to eq(now + 12.minutes) # the departure, not the arrival
      expect(timetable.next_time(now + 20.minutes)).to eq(now + 30.minutes)
      expect(timetable.next_time(now + 1.hour)).to be_nil
    end
  end

  it "asks for every train when no line is given" do
    plain = described_class.new({ "8001875" => "Eschenau" }, api: api)
    plain.refresh(now)

    expect(api).to have_received(:stops).with("8001875", now - 1.hour, now + 1.hour, line: nil)
  end
end
