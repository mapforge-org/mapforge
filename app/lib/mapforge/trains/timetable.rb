module Mapforge
  module Trains
    # The stop events of one route, kept current. DbApi is the transport, this is the state it
    # accumulates: one board answers for one station and one time window, so only the merged stops
    # answer "where is everything right now".
    #
    # It is keyed on journey and station, and the journey id inside is what ties the stops of one
    # train together across the stations of the route.
    class Timetable
      # Every board has the planned and the best known times. 2 requests per station and minute stay
      # far under the 10 requests/s of the free OpenBoards plan.
      REFRESH_INTERVAL = 60

      # names is { eva => station name }, the names being there so every log line says which station
      # contributed what. line is the OpenBoards line name, transport.line.name on every board entry,
      # eg "RB21" or "S1". Without it every train calling at one of the stations is kept, whatever
      # line it belongs to.
      def initialize(names, line: nil, api: DbApi.new)
        @names = names
        @line = line
        @api = api
        @stops = {} # the stops of DbApi#stops, merged across stations and refreshes
        @fetched_at = nil
      end

      def size = @stops.size

      # Stops grouped per train, in travel order
      def trips
        @stops.values.group_by { |stop| stop[:trip] }
              .transform_values { |stops| stops.sort_by { |stop| stop[:arrival] || stop[:departure] } }
      end

      def by_station
        @stops.values.group_by { |stop| stop[:eva] }
      end

      # When the next stop of the whole route is due, or nil. Only interesting while nothing runs.
      def next_time(after)
        @stops.values.filter_map { |stop| stop[:departure] || stop[:arrival] }.select { |time| time > after }.min
      end

      # The window reaches an hour back, so a train that is already rolling at the start is complete,
      # and an hour ahead. Stops that are two hours gone are forgotten to keep the hash from growing.
      def refresh(now)
        return unless @fetched_at.nil? || now - @fetched_at >= REFRESH_INTERVAL
        load(now)
        @stops.delete_if { |_id, stop| (stop[:arrival] || stop[:departure]) < now - 2.hours }
        @fetched_at = now
      end

      private

      # The rescue sits inside the loop: one station failing is not the run failing, and its stops
      # from the last refresh stay
      def load(now)
        before = size
        @names.each do |eva, name|
          stops = @api.stops(eva, now - 1.hour, now + 1.hour, line: @line)
          @stops.merge!(stops)
          detail(eva, name, stops.values.map { |stop| "#{at(stop)} to #{stop[:destination] || 'somewhere'}" })
        rescue DbApi::Error => e
          Rails.logger.warn "  board of #{name} failed: #{e.message}"
        end
        Rails.logger.info "Timetable: #{size - before} new stops#{" of line #{@line}" if @line}, #{size} stops known in total"
      end

      def at(stop)
        minutes = Tools.delay(stop)
        "#{Tools.hhmm(stop[:departure] || stop[:arrival])}#{" (+#{minutes})" if minutes.positive?}"
      end

      # One line per eva number, so it is visible which station contributes what
      def detail(eva, name, entries)
        Rails.logger.debug { "  #{eva} #{name}: #{entries.presence&.join(', ') || 'nothing'}" }
      end
    end
  end
end
