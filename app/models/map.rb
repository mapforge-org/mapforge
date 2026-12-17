class Map
  include ActiveModel::Model
  include Mongoid::Document
  include Mongoid::Timestamps
  include Turbo::Broadcastable

  has_many :layers, dependent: :destroy

  # Many-to-many relationship with users (stores owner_ids array)
  has_and_belongs_to_many :owners,
    class_name: "User",
    inverse_of: nil

  # Stores tag_ids, see db/seeds/tags.yml for the standard tags
  has_and_belongs_to_many :tags, inverse_of: nil

  # implicit_order_column is not supported by mongoid
  default_scope { sorted(:created_at, :asc) }
  scope :listed, -> { where(view_permission: "listed") }
  scope :tagged, ->(tags) { all_of(:tag_ids.in => tags.pluck(:id)) }
  scope :tutorial, -> { tagged(Tag.where(key: "tutorial")) }
  scope :featured, -> { where(featured: true) }
  scope :trains, -> { tagged(Tag.where(key: "train")) }
  scope :search, ->(term) {
    regex = /#{Regexp.escape(term)}/i
    where(:$or => [ { name: regex }, { description: regex } ])
  }
  scope :sorted, ->(col, dir) {
    col = "created_at" unless col.present?
    dir = %w[asc desc].include?(dir) ? dir.to_s : "asc"
    reorder(col.to_sym => dir.to_sym)
  }

  field :base_map, type: String, default: -> { default_base_map }
  field :center, type: Array
  field :zoom, type: String
  field :terrain, type: Boolean
  field :hillshade, type: Boolean
  field :contours, type: Boolean
  field :globe, type: Boolean
  field :pitch, type: String
  field :bearing, type: String
  field :name, type: String
  field :description, type: String
  field :private_id, type: String, default: -> { SecureRandom.hex(6) }
  field :public_id, type: String, default: -> { SecureRandom.hex(4) }
  field :viewed_at, type: DateTime
  field :view_count, type: Integer, default: 0
  field :featured, type: Boolean, default: false
  field :share_cursor, type: Boolean
  field :template, type: Boolean
  field :edit_permission, type: String, default: "link" # 'private', 'link'
  field :view_permission, type: String, default: "link" # 'private', 'link', 'listed'
  # Layer ids, the first draws on top. Empty until a user reorders the layers.
  field :layer_order, type: Array, default: []
  # The region of the creator, used only for the preview screenshot: the screenshot browser
  # runs on the server and has no useful IP. Rounded, see docs/privacy.md.
  field :creator_center, type: Array
  field :creator_zoom, type: Integer

  index({ public_id: 1 }, unique: true, background: true)
  index({ private_id: 1 }, unique: true, background: true)
  index({ view_permission: 1 }, background: true)
  index({ owner_ids: 1 }, background: true)
  index({ tag_ids: 1 }, background: true)

  # Only BASE_MAPS are available in the UI
  BASE_MAPS = [ "versatilesColorful", "satelliteStreets", "openTopoTiles",
    "openfreemapLiberty", "protomapsLight", "versatilesGraybeard", "versatilesEclipse",
    "stamenWatercolorTiles", "cyclosmTiles", "basemapWorld", "artistic" ]
  # App admins can also select from these maps
  EXPERIMENTAL_MAPS = [ "stamenTonerTiles", "thunderforestCycle", "versatilesGraybeardSnow", "thunderforestContrast", "versatilesSatelliteStreets" ]

  STADIA_MAPS = [ "stamenTonerTiles", "stamenWatercolorTiles" ]
  OPENFREE_MAPS = [ "openfreemapPositron", "openfreemapBright", "openfreemapLiberty" ]
  VERSATILES_MAPS = [ "versatilesColorful", "versatilesGraybeard", "versatilesGraybeardSnow", "artistic", "versatilesSatelliteStreets" ]
  MAPTILER_MAPS = [ "maptilerBuildings", "maptilerHybrid", "maptilerDataviz",
    "maptilerStreets", "maptilerNoStreets", "maptilerWinter",
    "maptilerBike", "maptilerBasic" ]
  PROTOMAPS_MAPS = [ "protomapsLight" ]
  THUNDERFOREST_MAPS = [ "thunderforestCycle", "thunderforestContrast" ]
  OTHER_MAPS = [ "cyclosmTiles", "satelliteStreets", "osmRasterTiles" ]

  PLAYGROUND_ID = "playground"

  DEFAULT_CENTER = [ 11.077, 49.447 ].freeze
  DEFAULT_ZOOM = 10
  DEFAULT_PITCH = 0
  DEFAULT_BEARING = 0
  DEFAULT_TERRAIN = false
  DEFAULT_HILLSHADE = false
  DEFAULT_GLOBE = false
  DEFAULT_CONTOURS = false

  # mongoid callbacks: https://www.mongodb.com/docs/mongoid/current/data-modeling/callbacks/
  before_create :create_default_layer
  # broadcasts: https://www.rubydoc.info/github/hotwired/turbo-rails/Turbo/Streams/Broadcasts
  after_create do
    # using refresh to make sure map access is authorized
    broadcast_refresh_to("admin_maps_list")
    broadcast_refresh_to("public_maps_list") if view_permission == "listed"
    # broadcast_prepend_to("admin_maps_list", target: "maps", partial: "maps/map",
    #  locals: { rw: true, avatar: true, delete: true, last_change: true })
  end
  after_update(
    if: proc { |record|
      record.saved_change_to_attribute?(:name) ||
      record.saved_change_to_attribute?(:view_permission)
    }
  ) do
    broadcast_refresh_to("admin_maps_list")
    if view_permission == "listed" || saved_change_to_attribute?(:view_permission, from: "listed")
      broadcast_refresh_to("public_maps_list")
    end
  end
  after_save :broadcast_update

  after_destroy do
    delete_screenshot
    # Note: cannot broadcast well to my_maps_list because the stream is not user-specific
    broadcast_refresh_to("admin_maps_list")
    broadcast_refresh_to("public_maps_list") if view_permission == "listed"
  end

  validates :public_id, uniqueness: { message: "public_id already taken" },
    format: { without: /\//, message: "public_id cannot contain a '/'" },
    if: :will_save_change_to_public_id?
  validates :private_id, uniqueness: { message: "private_id already taken" },
    format: { without: /\//, message: "private_id cannot contain a '/'" },
    if: :will_save_change_to_private_id?
  validates :view_permission, inclusion: { in: %w[private link listed] }
  validates :edit_permission, inclusion: { in: %w[private link] }

  # Map ids arrive from URLs, websocket payloads and form params, so they are not
  # always strings. A Hash reaches Mongo as an operator: { "$ne" => nil } matches any map.
  def self.by_private_id(id)
    unscoped.find_by(private_id: id.to_s)
  end

  # A ulogger private_id is numeric and can collide with an all-digit public_id,
  # so resolve the private_id match first instead of taking an arbitrary $or hit.
  def self.by_any_id(id)
    id = id.to_s
    maps = unscoped.or({ private_id: id }, { public_id: id }).to_a
    maps.find { |map| map.private_id == id } || maps.first
  end

  # Check if a user is an owner
  def owned_by?(user)
    return false unless user
    owner_ids.include?(user.id)
  end

  # Add an owner (idempotent)
  def add_owner(user)
    return if owned_by?(user) || playground?
    owners << user
  end

  def playground?
    private_id == PLAYGROUND_ID
  end

  # Remove an owner (allows maps with no owners for anonymous/demo maps)
  def remove_owner(user)
    owners.delete(user)
  end

  # Most maps have no tags, so no query for them: properties runs on every broadcast
  def tag_keys
    tag_ids.empty? ? [] : tags.map(&:key)
  end

  def tag_keys=(keys)
    self.tags = keys.map { |key| Tag.for(key) }
  end

  def properties
    default_center, default_zoom = default_view if center.nil? || zoom.nil?
    { name: name,
     description: description,
     public_id: public_id,
     base_map: get_base_map,
     tags: tag_keys,
     center: center,
     default_center: center ? nil : default_center, # only set when no center defined
     zoom: zoom,
     default_zoom: zoom ? nil : default_zoom, # only set when no zoom defined
     pitch: pitch || DEFAULT_PITCH,
     bearing: bearing || DEFAULT_BEARING,
     terrain: terrain || DEFAULT_TERRAIN,
     hillshade: hillshade || DEFAULT_HILLSHADE,
     contours: contours || DEFAULT_CONTOURS,
     globe: globe || DEFAULT_GLOBE,
     share_cursor: share_cursor || false,
     view_permission: view_permission,
     edit_permission: edit_permission }
  end

  def self.provider_keys
    { mapbox: ENV["MAPBOX_KEY"],
     maptiler: ENV["MAPTILER_KEY"],
     openrouteservice: ENV["OPENROUTESERVICE_KEY"],
     thunderforest: ENV["THUNDERFOREST_KEY"],
     protomaps: ENV["PROTOMAPS_KEY"],
     indoorequal: ENV["INDOOREQUAL_KEY"] }
  end

  # By default returns layer summaries only (features stream per-layer from the layer URL).
  # Pass include_features: true for a self-contained, re-importable export (Share > Map export).
  # updated_at is exposed top-level so the client's reconnect handler can compare it against
  # /properties to decide whether a full reload is needed.
  def to_json(include_features: false)
    layers_json = ordered_layers.map do |l|
      json = l.to_summary_json
      json[:geojson] = l.to_geojson if include_features
      json
    end
    { properties: properties, updated_at: updated_at, layers: layers_json }.to_json
  end

  # Layers missing from layer_order keep their created_at order and sort after the listed ones
  def ordered_layers
    rank = layer_order.each_with_index.to_h
    layers.to_a.sort_by { |l| [ rank[l.id.to_s] || Float::INFINITY, l.created_at ] }
  end

  # flattened geojson collection of all layers
  def to_geojson
    { type: "FeatureCollection",
     features: features.raw.map { |f| Feature.geojson(f) } }
  end

  def to_gpx
    # https://github.com/hiroaki/ruby-gpx?tab=readme-ov-file#examples
    GPX::GeoJSON.convert_to_gpx(
      name:,
      description:,
      geojson_data: to_geojson.to_json,
      line_string_feature_to_track: ->(ls, trk) { trk.name = ls["properties"]["title"] || ls["properties"]["name"] || ls["id"] }
    )
  end

  def features
    @features ||= Feature.in(layer: layers.geojson.pluck(:id))
  end

  def features_count
    # Use to_a here to avoid additional db query. Mongoid always runs a query to sum()
    layers.to_a.sum(&:features_count)
  end

  def self.create_from_file(path)
    file = File.read(path)
    map_hash = JSON.parse(file)

    # "type" is the pre-tags field, still present in older exports. Older exports also carry the
    # "featured" tag, which an import should not take over.
    properties = map_hash["properties"]
    map = Map.create!(properties.except("default_center", "default_zoom", "public_id", "type", "tags")
      .merge("tag_keys" => Array(properties["tags"]) - [ "featured" ]))
    map.layers.delete_all
    map_hash["layers"].each do |layer|
      features = Feature.from_collection(layer["geojson"])
      attributes = layer.slice("name", "type", "query", "heatmap", "cluster", "show")
      map.layers << Layer.create!(attributes.merge(features: features))
    end

    Rails.logger.info "Created map with #{map.features_count} features from #{path}"
    Rails.logger.info "Public id: #{map.public_id}, private id: #{map.private_id}"
    map
  end

  def clone_with_layers
    clone = dup
    clone.update(created_at: Time.zone.now, updated_at: Time.zone.now,
      private_id: fields["private_id"].default_val.call,
      public_id: fields["public_id"].default_val.call,
      view_count: 0, viewed_at: nil)
    clone.layers = ordered_layers.map { |l| l.clone_with_features }
    # the cloned layers have new ids
    clone.set(layer_order: clone.layers.map { |l| l.id.to_s }) if layer_order.present?
    clone
  end

  def screenshot
    "/previews/#{updated_at.to_i}/#{safe_public_id}.jpg" if File.exist?(screenshot_file)
  end

  def screenshot_file
    Rails.root.join("public/previews/#{safe_public_id}.jpg").to_s
  end

  def private_map_path
    Rails.application.routes.url_helpers.map_path(id: private_id, name: name)
  end

  def public_map_path
    Rails.application.routes.url_helpers.map_path(id: public_id, name: name)
  end

  # The seed can be an export of the author's own tutorial map, so its greeting can carry a name.
  def self.tutorial_map(user)
    map = user&.owned_maps&.tutorial&.first
    return map if map

    map = Map.create_from_file(Rails.root.join("db/seeds/demo.json"))
    Yabeda.maps_created.increment(kind: "tutorial", owner: user ? "user" : "anonymous", user: user&.id.to_s)
    map.update(tag_keys: [ "tutorial" ])
    map.add_owner(user) if user
    greeting = [ "Welcome", user&.name&.split&.first, "to the Tutorial" ].compact.join(" ")
    map.features.where("properties.label" => /\AWelcome .*Tutorial\z/).update_all("properties.label" => greeting)
    map
  end

  def self.playground
    find_by(private_id: PLAYGROUND_ID) ||
      create_from_file(Rails.root.join("db/seeds/demo.json")).tap { |map| map.update!(private_id: PLAYGROUND_ID) }
  end

  # Maps a span in km to a zoom level. Used for the extent of the map features and
  # for the accuracy radius of an IP lookup.
  def self.zoom_for_distance(distance_km)
    case distance_km
    when 0 then DEFAULT_ZOOM
    when 0..1 then 16
    when 1..4 then 14
    when 4..10 then 12
    when 10..50 then 10
    when 50..100 then 9
    when 100..200 then 8
    when 200..1000 then 6
    when 1000..2000 then 4
    else 2
    end
  end

  # Coarse enough to name a region, not a person. About 11km.
  def self.coarse_center(center)
    center&.map { |coord| coord.round(1) }
  end

  private

  def create_default_layer
    layers << Layer.create!(map: self, type: "geojson") unless layers.present?
  end

  # Reading every feature geometry is the slow part of a large map page view. The cache
  # version is updated_at (nsec), which every feature change bumps through the touch chain.
  def default_view
    Rails.cache.fetch([ "map_default_view", self ]) do
      points = all_points
      [ calculated_center(points), calculated_zoom(points) ]
    end
  end

  def all_points
    coordinates = features.only(:geometry).raw.map { |f| Feature.drop_elevation(f.dig("geometry", "coordinates")) }
    coordinates.flatten.each_slice(2).to_a
  end

  # setting center to average of all coordinates.
  # nil when there is nothing to frame, so the client falls back to the request-time
  # view (MapsController#set_client_view).
  def calculated_center(coordinates = all_points)
    return nil if coordinates.blank?
    average_latitude = coordinates.map(&:first).reduce(:+) / coordinates.size.to_f
    average_longitude = coordinates.map(&:last).reduce(:+) / coordinates.size.to_f
    Rails.logger.info("Calculated map (#{id}) center: #{[ average_latitude, average_longitude ]}")
    [ average_latitude, average_longitude ]
  end

  def calculated_zoom(coordinates = all_points)
    return nil if coordinates.blank?
    point1 = RGeo::Geographic.spherical_factory.point(coordinates.map(&:first).max, coordinates.map(&:last).max)
    point2 = RGeo::Geographic.spherical_factory.point(coordinates.map(&:first).min, coordinates.map(&:last).min)
    distance_km = point1.distance(point2) / 1000
    Rails.logger.info("Calculated map (#{id}) feature distance: #{distance_km} km")
    self.class.zoom_for_distance(distance_km)
  end

  def get_base_map
    if MAPTILER_MAPS.include?(base_map)
      return base_map if ENV["MAPTILER_KEY"].present?
      logger.warn("Cannot use maptiler map #{base_map} without MAPTILER_KEY. Falling back to: #{default_base_map}")
      return default_base_map
    elsif PROTOMAPS_MAPS.include?(base_map)
      return base_map if ENV["PROTOMAPS_KEY"].present?
      logger.warn("Cannot use protomaps map #{base_map} without PROTOMAPS_KEY. Falling back to: #{default_base_map}")
      return default_base_map
    elsif THUNDERFOREST_MAPS.include?(base_map)
      return base_map if ENV["THUNDERFOREST_KEY"].present?
      logger.warn("Cannot use thunderforest map #{base_map} without THUNDERFOREST_KEY. " \
        "Falling back to: #{default_base_map}")
      return default_base_map
    elsif (BASE_MAPS + OPENFREE_MAPS + VERSATILES_MAPS + STADIA_MAPS + OTHER_MAPS).include?(base_map) || base_map == "test"
      return base_map
    end
    logger.warn("Map '#{base_map}' not found, falling back to #{default_base_map}")
    default_base_map
  end

  def default_base_map
    ENV["DEFAULT_MAP"] || "versatilesColorful"
  end

  def broadcast_update
    ActionCable.server.broadcast("map_channel_#{public_id}",
      { event: "update_map", map: properties.as_json, layer_order: layer_order, map_updated_at: updated_at })
  end

  def delete_screenshot
    File.delete(screenshot_file) if File.exist?(screenshot_file)
  end

  # make public id safe for file names
  def safe_public_id
    separator = "_"
    public_id.strip
      .gsub(/[^\w.-]+/, separator)
      .gsub(/#{separator}+/, separator)
      .gsub(/\A#{separator}+|#{separator}+\z/, "")
  end
end
