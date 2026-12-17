class MapsController < ApplicationController
  include MapListFilters

  before_action :set_map, only: %i[show properties feature garmin_upload layer destroy copy]
  before_action :set_map_mode, only: %i[show properties feature garmin_upload layer]
  before_action :set_client_view, only: %i[show]
  before_action :join, only: %i[show]
  before_action :set_global_js_values, only: %i[show tutorial]
  before_action :check_permissions, only: %i[show properties feature garmin_upload layer]
  before_action :require_login, only: %i[my copy]
  before_action :require_map_owner, only: %i[destroy]
  # Visitors without login get no session cookie (ApplicationController#disable_session_cookies),
  # so their CSRF token can never verify.
  skip_forgery_protection only: %i[tutorial create]

  # A release can change the JSON format, so a 304 must not outlive it
  etag { FrontpageController::BUILD_INFO[:sha] }

  rate_limit to: 5, within: 15.minutes, only: %i[create tutorial]

  layout "map", only: [ :show, :tutorial ]

  def index
    @maps = filter_and_sort_maps(Map.unscoped.listed.includes(:layers, :owners), default_sort: "view_count")
  end

  def my
    @recent_maps = load_recent_maps(@user.recent_map_ids)
    @my_maps = filter_and_sort_maps(@user.owned_maps.includes(:layers, :owners, :tags))
    @garmin_courses = @user.garmin_courses_by_map

    respond_to do |format|
      format.html # full page
      format.turbo_stream # for partial updates via Turbo/Stimulus
    end
  end

  def show
    respond_to do |format|
      format.html do
        unless params["viewcount"] == "false"
          # Defer view_count update until after the response is flushed so it doesn't add to TTFB.
          map_id = @map.id
          request.env["rack.after_reply"] ||= []
          request.env["rack.after_reply"] << -> {
            # Avoid 'updated_at' update
            Map.collection.update_one(
              { _id: map_id },
              { "$inc" => { view_count: 1 }, "$set" => { viewed_at: Time.now } }
            )
          }
        end
        @map_properties = @map.properties
        @user&.track_map_view(params[:id])

        gon.map_id = params[:id]
        gon.map_mode = @map_mode
        gon.rails_env = Rails.env
        gon.csrf_token = form_authenticity_token
        gon.map_properties = @map_properties
        gon.client_center = @client_center
        gon.client_zoom = @client_zoom
        gon.map_layers = @map.ordered_layers.map(&:to_summary_json)
        gon.map_updated_at = @map.updated_at
        gon.garmin_course_ids = @user&.garmin_course_ids || {}

        case params["engine"]
        when "deck"
          render "deck"
        else
          render "maplibre"
        end
      end
      format.json do
        # the client loads the plain json on every map open, only 'export' is a download
        Yabeda.map_downloads.increment(format: "mapforge") if params[:export].present?
        # updated_at bumps on any feature/layer/map change via the touch chain,
        # so it's a sufficient (and private) validator for a 304 on repeat loads.
        if stale?(etag: @map.updated_at.iso8601(6))
          render json: @map.to_json(include_features: params[:export].present?)
        end
      end
      format.geojson do
        Yabeda.map_downloads.increment(format: "geojson")
        render json: @map.to_geojson
      end
      format.gpx do
        Yabeda.map_downloads.increment(format: "gpx")
        name = @map.name.presence&.parameterize || @map.public_id
        send_data @map.to_gpx, filename: name + ".gpx", disposition: "attachment"
      end
    end
  end

  def tutorial
    @map = Map.tutorial_map(@user)
    redirect_to map_url(id: @map.private_id)
  end

  def playground
    redirect_to Map.playground.private_map_path
  end

  def create
    @map = Map.new(creator_view)
    @map.add_owner(@user) if @user
    @map.save!
    count_map_created("map")

    redirect_to @map.private_map_path, notice: "Map was successfully created."
  end

  def copy
    require_map_owner if @map.view_permission == "private"
    return if performed?
    cloned_map = @map.clone_with_layers
    cloned_map.update(owners: [ @user ], name: "Copy of " + @map.name.to_s)
    count_map_created("copy")
    redirect_to cloned_map.private_map_path, notice: "Map was successfully copied."
  end

  # Endpoint for reloading map properties
  def properties
    properties = { properties: @map.properties, updated_at: @map.updated_at,
                   layers: @map.ordered_layers.map(&:to_summary_json) }
    render json: properties
  end

  def feature
    feature = @map.features.find(params["feature_id"])
    head :not_found and return unless feature
    respond_to do |format|
      format.geojson {
        Yabeda.feature_exports.increment(format: "geojson")
        render json: feature.to_geojson
      }
      format.gpx {
        Yabeda.feature_exports.increment(format: "gpx")
        name = feature.properties["title"].presence || feature.id
        send_data feature.to_gpx, filename: "#{name}.gpx", disposition: "attachment"
      }
    end
  end

  def garmin_upload
    # A user who linked Garmin before the keys were removed still has a token
    head :not_found and return if ENV["GARMIN_CLIENT_ID"].blank?
    feature = @map.features.find(params["feature_id"])
    head :not_found and return unless feature&.geometry&.dig("type") == "LineString"
    head :unauthorized and return unless @user&.garmin_token
    result, course_id = @user.upload_garmin_course(feature)
    Yabeda.feature_exports.increment(format: "garmin")
    render json: { result:, course_id: }
  rescue OAuth2::Error => e
    Rails.logger.warn "Garmin upload failed: #{e.response.status} #{e.response.body}"
    # 401 from the course call, 400 invalid_grant from the token refresh: the user has to connect again
    if e.response.status == 401 || e.code == "invalid_grant"
      @user.update!(garmin_token: nil)
      head :unauthorized
    elsif e.response.status == 412
      render json: { error: _("Allow courses for Mapforge in your Garmin Connect account") }, status: :forbidden
    else
      render json: { error: e.description.presence || e.response.body }, status: :bad_gateway
    end
  end

  def layer
    layer = @map.layers.find(params["layer_id"])
    head :not_found and return unless layer
    # Sending 304 on repeat loads un unchanged layer.
    render json: layer.to_geojson if stale?(etag: layer.updated_at.iso8601(6))
  end

  # Turbo sends the DELETE request automatically with Content-Type: text/vnd.turbo-stream.html
  # The refresh morphs the page, so the list and its count stay correct with any filter.
  # Turbo ignores a refresh with the id of its own request, so the stream must not have one.
  def destroy
    @map.destroy!
    # there is an additional broadcast from the model, for the public + admin lists
    render turbo_stream: turbo_stream.refresh(request_id: nil)
  end

  private

  # Prometheus needs every declared label, so an anonymous request passes an empty user id.
  def count_map_created(kind)
    Yabeda.maps_created.increment(kind:, owner: @user ? "user" : "anonymous", user: @user&.id.to_s)
  end

  # The opening view for this request only. A map with no center of its own opens at the
  # location of the visitor. The screenshot browser has no useful IP, so it takes the
  # region that the creator had.
  def set_client_view
    view = ip_location if @map.center.nil? && @map_mode != "static"
    view ||= { center: @map.creator_center, zoom: @map.creator_zoom }
    @client_center = view[:center] || Map::DEFAULT_CENTER
    @client_zoom = view[:zoom] || Map::DEFAULT_ZOOM
  end

  def creator_view
    location = ip_location
    return {} unless location
    { creator_center: Map.coarse_center(location[:center]), creator_zoom: location[:zoom] }
  end

  # Returns { center:, zoom: } for the client IP, or nil.
  def ip_location
    # https://github.com/yhirose/maxminddb
    ret = MAXMIND_DB&.lookup(request.remote_ip)
    center = [ ret.location.longitude, ret.location.latitude ] if ret&.found?
    unless center&.all?
      Rails.logger.warn "Cannot detect location for IP #{request.remote_ip}"
      Yabeda.geolocation_lookup_failures.increment({})
      return nil
    end
    radius_km = ret.location.accuracy_radius
    zoom = radius_km && Map.zoom_for_distance(radius_km * 2)
    Rails.logger.info "Client IP: #{request.remote_ip}, coords: #{center.inspect}, " \
      "accuracy: #{radius_km}km, zoom: #{zoom}, loc: #{ret.country.name}/#{ret.city.name}"
    Yabeda.geolocation_lookup_successes.increment({})
    { center: center, zoom: zoom }
  rescue => e
    Rails.logger.error "Error getting IP coordinates: #{e.message}"
    Yabeda.geolocation_lookup_failures.increment({})
    nil
  end

  # Batch-load recent maps in 2 queries instead of 2N individual find_by calls.
  # Looks up by private_id (rw) and public_id (ro), preserving view order.
  def load_recent_maps(ids)
    return [] if ids.blank?
    by_private = Map.unscoped.in(private_id: ids).includes(:owners).index_by(&:private_id)
    by_public = Map.unscoped.in(public_id: ids).includes(:owners).index_by(&:public_id)
    recent = ids.filter_map do |id|
      if (map = by_private[id])
        [ map, true ]
      elsif (map = by_public[id])
        [ map, false ]
      end
    end
    # A map viewed in both modes is stored twice (public_id and private_id), show only the rw entry
    recent.group_by { |map, _rw| map.id }.values.map { |dupes| dupes.find { |_map, rw| rw } || dupes.first }
  end

  def require_map_owner
    if !(@user&.admin? || @map.owned_by?(@user))
      Rails.logger.warn "Map view requires owner permissions, but current user isn't."
      # With a 302, the browser repeats a DELETE request on the redirect target
      redirect_to maps_path, status: :see_other
    end
  end

  def set_global_js_values
    gon.map_keys = Map.provider_keys
  end

  def set_map
    @map = Map.by_any_id(params[:id])
    render_not_found unless @map
  end

  def set_map_mode
    @map_mode = (params[:id] == @map.private_id.to_s) ? "rw" : "ro"
    @map_mode = "static" if params["static"]
    allow_iframe if @map_mode == "ro" || params["static"]
  end

  def join
    if @map_mode == "rw" && params["join"] == "true" && @user
      @map.add_owner(@user)
    end
  end

  def check_permissions
    require_map_owner if [ "ro", "static" ].include?(@map_mode) && @map.view_permission == "private"
    require_map_owner if [ "rw" ].include?(@map_mode) && @map.edit_permission == "private"
  end
end
