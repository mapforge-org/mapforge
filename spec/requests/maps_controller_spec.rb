require "rails_helper"

describe MapsController do
  let(:map) { create(:map) }

  # The client's reconnect handler compares the map's updated_at (from /properties)
  # against the value loaded with the full map (from /m/:id.json) to decide whether a
  # full reload is needed. Both endpoints must expose it as a top-level field.
  describe "#show (json)" do
    it "includes the map updated_at" do
      get map_json_path(id: map.public_id)
      expect(response).to have_http_status(:ok)
      expect(JSON.parse(response.body)["updated_at"]).to be_present
    end

    it "counts only the export as a download" do
      expect { get map_json_path(id: map.public_id) }
        .not_to change { Yabeda.map_downloads.get(format: "mapforge").to_i }
      expect { get map_json_path(id: map.public_id, export: true) }
        .to change { Yabeda.map_downloads.get(format: "mapforge").to_i }.by(1)
    end

    it "returns the map json" do
      get map_json_path(id: map.public_id)
      expect(JSON.parse(response.body)).to eq(JSON.parse(map.to_json))
    end
  end

  describe "#show (geojson)" do
    it "returns the map features" do
      create(:feature, :line_string, layer: map.layers.first)
      get map_geojson_path(id: map.public_id)
      expect(JSON.parse(response.body)).to eq(JSON.parse(map.to_geojson.to_json))
    end
  end

  describe "#show (gpx)" do
    it "counts the download" do
      expect { get map_gpx_path(id: map.public_id) }
        .to change { Yabeda.map_downloads.get(format: "gpx").to_i }.by(1)
    end

    it "sends the gpx as a file named after the map" do
      map = create(:map, name: "Test Map")
      get map_gpx_path(id: map.public_id)
      expect(response.headers["Content-Disposition"]).to include("attachment", 'filename="test-map.gpx"')
      expect(response.body).to include("<gpx")
    end
  end

  describe "#feature" do
    let!(:feature) { create(:feature, :point, title: "Poly Title", layer: map.layers.first) }

    it "counts the export" do
      expect { get map_feature_gpx_path(id: map.public_id, feature_id: feature.id) }
        .to change { Yabeda.feature_exports.get(format: "gpx").to_i }.by(1)
    end

    it "sends the gpx as a file named after the feature title" do
      get map_feature_gpx_path(id: map.public_id, feature_id: feature.id, name: "Poly_Title")
      expect(response.headers["Content-Disposition"]).to include("attachment", 'filename="Poly Title.gpx"')
      expect(response.body.scan(/<gpx/i).size).to eq(1)
    end

    it "returns the feature as geojson" do
      get map_feature_geo_path(id: map.public_id, feature_id: feature.id, name: "Poly_Title.geojson")
      expect(JSON.parse(response.body)).to eq(JSON.parse(feature.to_geojson.to_json))
    end
  end

  describe "#garmin_upload" do
    let(:user) { create(:user, garmin_token: { "access_token" => "abc", "expires_at" => 1.hour.from_now.to_i }) }
    let!(:feature) { create(:feature, :line_string, title: "Track", layer: map.layers.first) }
    let(:path) { map_feature_garmin_path(id: map.public_id, feature_id: feature.id) }

    let(:created) { instance_double(OAuth2::Response, parsed: { "courseId" => 43 }) }

    def garmin_error(status, body = "")
      OAuth2::Error.new(OAuth2::Response.new(Faraday::Response.new(status:, body:)))
    end

    before do
      allow(ENV).to receive(:[]).and_call_original
      allow(ENV).to receive(:[]).with("GARMIN_CLIENT_ID").and_return("id")
      sign_in(user)
    end

    it "is not available without GARMIN_CLIENT_ID" do
      allow(ENV).to receive(:[]).with("GARMIN_CLIENT_ID").and_return(nil)
      expect_any_instance_of(User).not_to receive(:upload_garmin_course)
      post path
      expect(response).to have_http_status(:not_found)
    end

    # Stubbed on the client, so the token still adds its Authorization header to the request
    it "creates the course and remembers its id" do
      allow_any_instance_of(OAuth2::Client).to receive(:request)
        .with(:post, "/training-api/courses/v1/course",
              hash_including(body: feature.to_garmin_course.to_json,
                             headers: { "Content-Type" => "application/json", "Authorization" => "Bearer abc" }))
        .and_return(created)
      expect { post path }.to change { Yabeda.feature_exports.get(format: "garmin").to_i }.by(1)
      expect(response.parsed_body).to eq("result" => "created", "course_id" => 43)
      expect(user.reload.garmin_course_ids).to eq(feature.id.to_s => 43)
    end

    it "keeps a mapping that another request saved during the upload" do
      allow_any_instance_of(OAuth2::Client).to receive(:request) do
        User.find(user.id).set("garmin_course_ids.other" => 7)
        created
      end
      post path
      expect(user.reload.garmin_course_ids).to eq("other" => 7, feature.id.to_s => 43)
    end

    it "takes over an expired upload lock and releases it" do
      user.update!(garmin_lock: { "owner" => "crashed", "until" => 1.minute.ago })
      allow_any_instance_of(OAuth2::Client).to receive(:request).and_return(created)
      post path
      expect(response.parsed_body).to eq("result" => "created", "course_id" => 43)
      expect(user.reload.garmin_lock).to be_nil
    end

    it "refreshes an expired token and saves the new one" do
      user.update!(garmin_token: { "access_token" => "old", "refresh_token" => "r", "expires_at" => 1.hour.ago.to_i })
      fresh = OAuth2::AccessToken.new(OAuth2::Client.new("id", "secret"), "new", refresh_token: "r2",
                                                                               expires_at: 1.hour.from_now.to_i)
      allow_any_instance_of(OAuth2::AccessToken).to receive(:refresh).and_return(fresh)
      allow_any_instance_of(OAuth2::AccessToken).to receive(:post).and_return(created)
      post path
      expect(response.parsed_body).to eq("result" => "created", "course_id" => 43)
      expect(user.reload.garmin_token).to include("access_token" => "new", "refresh_token" => "r2")
    end

    it "gives up while another upload of the user holds the lock" do
      user.update!(garmin_lock: { "owner" => "other", "until" => 1.minute.from_now })
      allow_any_instance_of(User).to receive(:sleep)
      expect { post path }.to raise_error(RuntimeError, /still running/)
    end

    it "updates a course that was sent before" do
      user.update!(garmin_course_ids: { feature.id.to_s => 42 })
      expect_any_instance_of(OAuth2::Client).to receive(:request).once
        .with(:put, "/training-api/courses/v1/course/42",
              hash_including(body: feature.to_garmin_course.merge(courseId: 42).to_json))
      post path
      expect(response.parsed_body).to eq("result" => "updated", "course_id" => 42)
    end

    it "creates the course again when it was deleted in Garmin Connect" do
      user.update!(garmin_course_ids: { feature.id.to_s => 42 })
      allow_any_instance_of(OAuth2::AccessToken).to receive(:put).and_raise(garmin_error(404))
      allow_any_instance_of(OAuth2::AccessToken).to receive(:post).and_return(created)
      post path
      expect(response.parsed_body).to eq("result" => "created", "course_id" => 43)
      expect(user.reload.garmin_course_ids).to eq(feature.id.to_s => 43)
    end

    it "refuses a user without Garmin connection" do
      user.update!(garmin_token: nil)
      post path
      expect(response).to have_http_status(:unauthorized)
    end

    it "drops a token that Garmin rejects" do
      allow_any_instance_of(OAuth2::AccessToken).to receive(:post).and_raise(garmin_error(401))
      post path
      expect(response).to have_http_status(:unauthorized)
      expect(user.reload.garmin_token).to be_nil
    end

    it "reports a missing course permission" do
      allow_any_instance_of(OAuth2::AccessToken).to receive(:post).and_raise(garmin_error(412))
      post path
      expect(response).to have_http_status(:forbidden)
      expect(user.reload.garmin_token).to be_present
    end

    it "reports other Garmin errors" do
      allow_any_instance_of(OAuth2::AccessToken).to receive(:post).and_raise(garmin_error(400, "too many points"))
      post path
      expect(response).to have_http_status(:bad_gateway)
      expect(user.reload.garmin_token).to be_present
    end
  end

  describe "#show (preloads)" do
    it "preloads the map modules, and the draw modules only in edit mode" do
      get map_path(id: map.public_id)
      expect(response.body).to match(%r{rel="modulepreload" href="[^"]*/maplibre/map-})
      expect(response.body).not_to match(%r{rel="modulepreload" href="[^"]*/@mapbox--mapbox-gl-draw-})
      get map_path(id: map.private_id)
      expect(response.body).to match(%r{rel="modulepreload" href="[^"]*/@mapbox--mapbox-gl-draw-})
    end
  end

  describe "#show (share modal)" do
    let(:user) { create(:user) }
    let(:map) { create(:map, owners: [ user ]) }

    def share_href(selector)
      Nokogiri::HTML(response.body).at_css("#share-modal #{selector} a")&.[]("href")
    end

    it "offers the view, edit and download links in edit mode" do
      get map.private_map_path
      expect(share_href("#share-view-link")).to eq("/m/#{map.public_id}")
      expect(share_href("#share-edit-link")).to eq("/m/#{map.private_id}")
      downloads = Nokogiri::HTML(response.body).css("#share-modal .btn-download a").map { |a| a["href"] }
      expect(downloads).to eq([ "/m/#{map.public_id}.geojson", "/m/#{map.public_id}.gpx",
                                "/m/#{map.public_id}.json?export=true" ])
    end

    it "offers no ownership link to a visitor" do
      get map.private_map_path
      expect(share_href("#share-ownership-link")).to be_nil
    end

    it "offers the ownership link to the owner" do
      sign_in(user)
      get map.private_map_path
      expect(share_href("#share-ownership-link")).to eq("/m/#{map.private_id}?join=true")
    end

    it "offers the edit link to the owner in view mode" do
      sign_in(user)
      get map.public_map_path
      expect(share_href("#share-edit-link")).to eq("/m/#{map.private_id}")
    end

    it "offers only the view link to a visitor in view mode" do
      get map.public_map_path
      expect(share_href("#share-view-link")).to eq("/m/#{map.public_id}")
      expect(share_href("#share-edit-link")).to be_nil
    end
  end

  describe "#show (settings modal)" do
    def use_cases
      Nokogiri::HTML(response.body).at_css("#settings-modal details.feature-section-card")
    end

    def import_tile
      use_cases.at_css("button.welcome-tile[data-action='click->map--settings#importFile']")
    end

    it "opens the use cases on an untouched map" do
      get create(:map).private_map_path
      expect(use_cases).to have_attribute("open")
    end

    it "collapses the use cases on a named map" do
      get create(:map, name: "Use case test").private_map_path
      expect(use_cases).not_to have_attribute("open")
    end

    it "offers the import without images to a visitor" do
      get map.private_map_path
      expect(import_tile["data-accept"]).to eq(".gpx,.kml,.kmz,.geojson,.json,.umap")
      expect(import_tile.text).to include("Import data (gpx, kml)")
      expect(response.body).to include("Please log in to upload images")
    end

    it "offers the image import to a logged in user" do
      user = create(:user)
      sign_in(user)
      get map.private_map_path
      expect(import_tile["data-accept"]).to eq(".gpx,.kml,.kmz,.geojson,.json,.umap,image/*")
      expect(import_tile.text).to include("Import data (gpx, kml, image)")
      expect(response.body).not_to include("Please log in to upload images")
    end

    it "does not render the use cases in view mode" do
      get map.public_map_path
      expect(response.body).not_to include("welcome-tiles")
    end
  end

  describe "#show (deck engine)" do
    it "renders the deck.gl map" do
      get deck_path(map.public_id)
      expect(response).to have_http_status(:ok)
      expect(response.body).to include('id="deck-map"')
    end
  end

  describe "#properties" do
    it "includes the map updated_at" do
      get map_properties_path(id: map.public_id)
      expect(response).to have_http_status(:ok)
      expect(JSON.parse(response.body)["updated_at"]).to be_present
    end

    it "leaves the view defaults empty on a map without features" do
      get map_properties_path(id: create(:map, center: nil, zoom: nil).public_id)
      properties = JSON.parse(response.body)["properties"]
      expect(properties["default_center"]).to be_nil
      expect(properties["default_zoom"]).to be_nil
    end
  end

  describe "#show (garmin)" do
    it "passes the Garmin courses of the user to the client" do
      user = create(:user, garmin_course_ids: { "f1" => 43 })
      sign_in(user)
      get map_path(id: map.public_id)
      expect(response.body).to include('gon.garmin_course_ids={"f1":43}')
    end
  end

  describe "#show (view count)" do
    # rack.after_reply only runs under Puma, so the spec runs the deferred callbacks itself
    it "counts each view" do
      2.times do
        get map_path(id: map.public_id)
        request.env["rack.after_reply"].each(&:call)
      end
      expect(map.reload.view_count).to eq(2)
    end
  end

  # The client view is per request and never stored, so it travels on gon and not in
  # map_properties. A model broadcast has no request context and would overwrite it.
  describe "#show (client view)" do
    let(:map) { create(:map, center: nil, zoom: nil) }

    def gon_view(raw, params = {})
      result = MaxMindDB::Result.new(raw)
      stub_const("MAXMIND_DB", instance_double(MaxMindDB::Client, lookup: result))
      get map_path({ id: map.public_id }.merge(params))
      { center: JSON.parse(response.body[/^gon\.client_center=(.*?);$/, 1]),
        zoom: JSON.parse(response.body[/^gon\.client_zoom=(.*?);$/, 1]) }
    end

    it "derives the client zoom from the accuracy radius" do
      view = gon_view("location" => { "longitude" => 11.0, "latitude" => 49.0, "accuracy_radius" => 20 })
      expect(view[:center]).to eq [ 11.0, 49.0 ]
      expect(view[:zoom]).to eq 10
    end

    it "zooms out on a country wide accuracy radius" do
      view = gon_view("location" => { "longitude" => 11.0, "latitude" => 49.0, "accuracy_radius" => 1000 })
      expect(view[:zoom]).to eq 4
    end

    it "keeps the default zoom when the accuracy radius is missing" do
      view = gon_view("location" => { "longitude" => 11.0, "latitude" => 49.0 })
      expect(view[:center]).to eq [ 11.0, 49.0 ]
      expect(view[:zoom]).to eq Map::DEFAULT_ZOOM
    end

    it "falls back to the static defaults when the record has no coordinates" do
      view = gon_view("country" => { "names" => { "en" => "Germany" } })
      expect(view[:center]).to eq Map::DEFAULT_CENTER
      expect(view[:zoom]).to eq Map::DEFAULT_ZOOM
    end

    it "skips the lookup and uses the static zoom when the map has a center" do
      map.update!(center: [ 1.0, 2.0 ])
      view = gon_view("location" => { "longitude" => 11.0, "latitude" => 49.0, "accuracy_radius" => 20 })
      expect(view[:center]).to eq Map::DEFAULT_CENTER
      expect(view[:zoom]).to eq Map::DEFAULT_ZOOM
    end

    it "falls back to the creator region when the lookup finds nothing" do
      map.update!(creator_center: [ 7.6, 51.9 ], creator_zoom: 9)
      view = gon_view("country" => { "names" => { "en" => "Germany" } })
      expect(view[:center]).to eq [ 7.6, 51.9 ]
      expect(view[:zoom]).to eq 9
    end

    # The screenshot browser runs on the server, so its own location must not be used
    it "skips the lookup in static mode and uses the creator region" do
      map.update!(creator_center: [ 7.6, 51.9 ], creator_zoom: 9)
      view = gon_view({ "location" => { "longitude" => 11.0, "latitude" => 49.0, "accuracy_radius" => 20 } },
        { static: true })
      expect(view[:center]).to eq [ 7.6, 51.9 ]
      expect(view[:zoom]).to eq 9
    end
  end

  describe "access control" do
    let(:user) { create(:user) }

    context "with edit_permission private" do
      let(:map) { create(:map, edit_permission: "private", owners: [ user ]) }

      it "is not accessible via link" do
        get map.private_map_path
        expect(response).to redirect_to(maps_path)
      end

      it "is accessible for the owner" do
        sign_in(user)
        get map.private_map_path
        expect(response).to have_http_status(:ok)
      end
    end

    context "with edit_permission link" do
      let(:map) { create(:map, edit_permission: "link") }

      it "is accessible via link" do
        get map.private_map_path
        expect(response).to have_http_status(:ok)
      end

      it "asks a visitor without login to bookmark the edit link or log in" do
        get map.private_map_path
        expect(response.body).to include('id="edit-notice"')
        expect(response.body).to include(login_path(origin: map_path(map.private_id, join: true)))
      end

      it "shows no bookmark notice to a logged in user or in view mode" do
        get map.public_map_path
        expect(response.body).not_to include("edit-notice")
        sign_in(user)
        get map.private_map_path
        expect(response.body).not_to include("edit-notice")
      end
    end

    context "with view_permission private" do
      let(:map) { create(:map, view_permission: "private", owners: [ user ]) }

      it "is not accessible via link" do
        get map.public_map_path
        expect(response).to redirect_to(maps_path)
      end

      it "is accessible for the owner" do
        sign_in(user)
        get map.public_map_path
        expect(response).to have_http_status(:ok)
      end
    end

    context "with view_permission link" do
      let(:map) { create(:map, view_permission: "link") }

      it "is accessible via link" do
        get map.public_map_path
        expect(response).to have_http_status(:ok)
      end
    end

    context "with view_permission listed" do
      let(:map) { create(:map, view_permission: "listed") }

      it "is accessible via link" do
        get map.public_map_path
        expect(response).to have_http_status(:ok)
      end
    end

    context "with view_permission private, on the data endpoints" do
      let(:map) { create(:map, view_permission: "private", owners: [ user ]) }
      let!(:feature) { create(:feature, :point, layer: map.layers.first) }

      it "hides the properties and features from a visitor" do
        get map_properties_path(id: map.public_id)
        expect(response).to redirect_to(maps_path)
        get map_feature_geo_path(id: map.public_id, feature_id: feature.id)
        expect(response).to redirect_to(maps_path)
      end

      it "returns the properties and features to the owner" do
        sign_in(user)
        get map_properties_path(id: map.public_id)
        expect(response).to have_http_status(:ok)
        get map_feature_geo_path(id: map.public_id, feature_id: feature.id)
        expect(response).to have_http_status(:ok)
      end
    end

    context "when copying a private map" do
      let(:map) { create(:map, view_permission: "private") }

      it "refuses a user who does not own it" do
        sign_in(user)
        map
        expect { post copy_map_path(id: map.public_id) }.not_to change(Map, :count)
        expect(response).to redirect_to(maps_path)
      end
    end
  end

  describe "#index" do
    let(:user) { create(:user) }

    it "lists the public link of a listed map" do
      map = create(:map, view_permission: "listed")
      get maps_path
      expect(response.body).to include("/m/#{map.public_id}")
    end

    it "searches in map names" do
      create(:map, name: "Map1", view_permission: "listed")
      create(:map, name: "Map2", view_permission: "listed")
      get maps_path, params: { search: "Map1" }
      expect(response.body).to include("Map1")
      expect(response.body).not_to include("Map2")
    end

    it "searches for map owners" do
      create(:map, name: "Map1", view_permission: "listed")
      create(:map, name: "Map2", owners: [ user ], view_permission: "listed")
      get maps_path, params: { search: "user:#{user.id}" }
      expect(response.body).to include("Map2")
      expect(response.body).not_to include("Map1")
    end

    it "searches for tags by key and by localized name" do
      Tag.seed_standard
      create(:map, name: "Map1", view_permission: "listed", tags: [ Tag.for("hike") ])
      create(:map, name: "Map2", view_permission: "listed", tags: [ Tag.for("hike"), Tag.for("event") ])
      create(:map, name: "Map3", view_permission: "listed")
      get maps_path, params: { search: "tag:hike" }
      expect(response.body).to include("Map1", "Map2")
      expect(response.body).not_to include("Map3")
      get maps_path, params: { search: "#wanderung #Event" }
      expect(response.body).to include("Map2")
      expect(response.body).not_to include("Map1")
      get maps_path, params: { search: "#hik" }
      expect(response.body).not_to include("Map1")
    end

    it "filters by the tag field and proposes the tags of the listed maps with their map count" do
      Tag.seed_standard
      create(:map, name: "Map1", view_permission: "listed", tags: [ Tag.for("hike") ])
      create(:map, name: "Map2", view_permission: "listed")
      create(:map, name: "Map3", tags: [ Tag.for("hike") ])
      Tag.for("custom")
      get maps_path, params: { tag: "Hike" }
      expect(response.body).to include("Map1")
      expect(response.body).not_to include("Map2")
      options = Nokogiri::HTML(response.body).css(".tag-menu button").map { |option| option.text.squish }
      expect(options).to eq [ "Hike 1" ]
    end

    it "ignores the limit param and a sort column that the list does not offer" do
      get maps_path, params: { limit: "0", sort: "private_id" }
      expect(controller.instance_variable_get(:@sort)).to eq "view_count"
      expect(controller.instance_variable_get(:@maps).options[:limit]).to eq 300
    end

    it "lists every map again without a search" do
      create(:map, name: "Map1", view_permission: "listed")
      create(:map, name: "Map2", view_permission: "listed")
      get maps_path
      expect(response.body).to include("Map1")
      expect(response.body).to include("Map2")
    end
  end

  describe "#my" do
    let(:user) { create(:user) }

    before do
      sign_in(user)
    end

    it "shows the search without the tag field only when the user has maps, also when the search finds none" do
      create(:map)
      get my_path
      expect(response.body).not_to include('id="search"')
      expect(response.body).to include(%(href="#{playground_path}"))
      create(:map, owners: [ user ])
      get my_path, params: { search: "nothing" }
      expect(response.body).to include('id="search"')
      expect(response.body).not_to include('id="tag-filter"')
    end

    it "shows the pixelated placeholder asset for a map without a screenshot" do
      create(:map, owners: [ user ])
      get my_path
      image = Nokogiri::HTML(response.body).at_css(".map-card img.preview-image")
      expect(image["src"]).to start_with("/assets/preview")
      expect(image["class"]).to include("preview-placeholder")
    end

    it "links the Garmin courses of a map" do
      map = create(:map, owners: [ user ])
      feature = create(:feature, :line_string, layer: map.layers.first, properties: { "title" => "Morning ride" })
      two = create(:map, owners: [ user ])
      first, second = create_list(:feature, 2, :line_string, layer: two.layers.first)
      other = create(:map, owners: [ user ])
      user.update!(garmin_course_ids: { feature.id.to_s => 43, first.id.to_s => 44, second.id.to_s => 45, "deleted" => 7 })
      get my_path
      html = Nokogiri::HTML(response.body)
      link = html.at_css("#map-card-#{map.public_id} .map-card-garmin a")
      expect(link["href"]).to eq("https://connect.garmin.com/modern/course/43")
      expect(link.text).to eq("Garmin")
      expect(link["data-bs-title"]).to eq("Open course in Garmin Connect: Morning ride")
      expect(html.at_css("#map-card-#{two.public_id} .map-card-garmin").text.squish).to eq("Garmin (Track 1, Track 2)")
      expect(html.css("#map-card-#{two.public_id} .map-card-garmin a").map { it["href"][/\d+$/] }).to eq(%w[44 45])
      expect(html.at_css("#map-card-#{other.public_id} .map-card-garmin")).to be_nil
    end

    it "lists the private link of an own map" do
      map = create(:map, owners: [ user ])
      get my_path
      expect(response.body).to include("/m/#{map.private_id}")
    end

    it "searches in map names" do
      create(:map, name: "Map1", owners: [ user ])
      create(:map, name: "Map2", owners: [ user ])
      get my_path, params: { search: "Map1" }
      expect(response.body).to include("Map1")
      expect(response.body).not_to include("Map2")
    end
  end

  describe "#create" do
    let(:user) { create(:user) }

    before do
      sign_in(user)
      result = MaxMindDB::Result.new("location" => { "longitude" => 11.0776, "latitude" => 49.4471,
                                                     "accuracy_radius" => 20 })
      stub_const("MAXMIND_DB", instance_double(MaxMindDB::Client, lookup: result))
    end

    it "stores no center and no zoom, so every visitor resolves the view themselves" do
      post create_map_path
      map = user.reload.owned_maps.first
      expect(map.center).to be_nil
      expect(map.zoom).to be_nil
    end

    it "stores the rounded creator region for the preview screenshot" do
      post create_map_path
      map = user.reload.owned_maps.first
      expect(map.creator_center).to eq [ 11.1, 49.4 ]
      expect(map.creator_zoom).to eq 10
    end

    it "creates a map without an owner for a visitor without login" do
      allow_any_instance_of(ApplicationController).to receive(:session).and_return({})
      post create_map_path
      map = Map.last
      expect(response).to redirect_to(map.private_map_path)
      expect(map.owners).to be_empty
    end

    it "counts the map per user" do
      expect { post create_map_path }
        .to change { Yabeda.maps_created.get(kind: "map", owner: "user", user: user.id.to_s).to_i }.by(1)
    end

    it "counts anonymous maps with an empty user id" do
      allow_any_instance_of(ApplicationController).to receive(:session).and_return({})
      expect { post create_map_path }
        .to change { Yabeda.maps_created.get(kind: "map", owner: "anonymous", user: "").to_i }.by(1)
    end
  end

  describe "#destroy" do
    it "fails if not called from owning user or admin" do
      delete destroy_map_path(id: map.private_id)
      expect(response).to redirect_to(maps_path)
      expect(response).to have_http_status(:see_other)
      expect(map.reload).not_to be_destroyed
    end
  end

  describe "#tutorial" do
    let(:user) { create(:user) }

    it "creates new tutorial map for each guest user" do
      post tutorial_path
      post tutorial_path
      expect(Map.tutorial.count).to eq 2
    end

    it "greets guests without a name" do
      post tutorial_path
      labels = Map.tutorial.first.features.pluck(:properties).map { |p| p["label"] }
      expect(labels).to include("Welcome to the Tutorial")
      expect(labels.grep(/Thomas/)).to be_empty
    end

    it "greets logged in users by first name" do
      sign_in(user)
      post tutorial_path
      labels = Map.tutorial.first.features.pluck(:properties).map { |p| p["label"] }
      expect(labels).to include("Welcome First to the Tutorial")
    end

    it "creates tutorial map without a CSRF token" do
      ActionController::Base.allow_forgery_protection = true
      post tutorial_path
      expect(response).to redirect_to(map_path(id: Map.tutorial.first.private_id))
    ensure
      ActionController::Base.allow_forgery_protection = false
    end

    it "creates persistent tutorial map for each logged in user" do
      sign_in(user)
      post tutorial_path
      post tutorial_path
      expect(Map.tutorial.count).to eq 1
    end

    it "counts only the creation, not the reuse" do
      sign_in(user)
      counter = -> { Yabeda.maps_created.get(kind: "tutorial", owner: "user", user: user.id.to_s).to_i }
      expect { post tutorial_path }.to change(&counter).by(1)
      expect { post tutorial_path }.not_to change(&counter)
    end
  end

  describe "#playground" do
    it "reuses one shared map in edit mode with cursor sharing" do
      get playground_path
      get playground_path
      map = Map.find_by(private_id: "playground")
      expect(Map.where(private_id: "playground").count).to eq 1
      expect(map.share_cursor).to be true
      expect(response).to redirect_to(map.private_map_path)
    end

    it "shows no bookmark notice" do
      get playground_path
      get response.location
      expect(response.body).not_to include("edit-notice")
    end

    it "cannot be joined by a user" do
      get playground_path
      sign_in(create(:user))
      get map_path(id: Map::PLAYGROUND_ID, join: true)
      expect(Map.find_by(private_id: Map::PLAYGROUND_ID).owners).to be_empty
    end
  end

  describe "#layer" do
    let(:layer) { map.layers.first }

    before do
      create(:feature, :point, layer: layer)
      create(:feature, :line_string, layer: layer)
    end

    it "returns the layer's features as a GeoJSON FeatureCollection" do
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id)

      expect(response).to have_http_status(:ok)
      body = JSON.parse(response.body)
      expect(body["type"]).to eq "FeatureCollection"
      expect(body["features"].size).to eq 2
      # MapLibre's promoteId:'id' reads the id from properties
      expect(body["features"].map { |f| f["properties"]["id"] }).to all(be_present)
    end

    it "returns 404 for an unknown layer id" do
      get map_layer_geo_path(id: map.public_id, layer_id: BSON::ObjectId.new.to_s)
      expect(response).to have_http_status(:not_found)
    end

    it "denies access to a private map for non-owners" do
      map.update!(view_permission: "private")
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id)
      expect(response).to redirect_to(maps_path)
    end

    it "answers 304 when the layer did not change" do
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id)
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id),
        headers: { "If-None-Match" => response.headers["ETag"] }
      expect(response).to have_http_status(:not_modified)
    end

    it "sends the layer data again after a release" do
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id)
      etag = response.headers["ETag"]

      stub_const("FrontpageController::BUILD_INFO", { sha: "next-release" })
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id), headers: { "If-None-Match" => etag }
      expect(response).to have_http_status(:ok)
    end

    # A whole-second ETag sent a stale 304 when a feature changed in the same second
    it "sends the new layer data when the layer changed within the same second" do
      second = Time.zone.now.to_i
      layer.set(updated_at: Time.zone.at(second + 0.1))
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id)
      etag = response.headers["ETag"]

      layer.set(updated_at: Time.zone.at(second + 0.5))
      get map_layer_geo_path(id: map.public_id, layer_id: layer.id), headers: { "If-None-Match" => etag }
      expect(response).to have_http_status(:ok)
    end
  end

  describe "#map" do
    before do
      sign_in(user)
    end

    let(:user) { create(:user) }

    it "creates persistent tutorial map for each logged in user" do
      get map_path(id: map.private_id, join: true)

      expect(map.reload.owners).to eq [ user ]
    end

    it "renders the description as plain text in og:description" do
      map.update!(description: "# Hello **world**\n\n<b>bold</b>")

      get map_path(id: map.public_id)

      expect(response.body).to include('<meta content="Hello world bold" property="og:description">')
    end
  end

  describe "#load_recent_maps" do
    let(:controller) { described_class.new }
    let(:map1) { create(:map) }
    let(:map2) { create(:map) }
    let(:map3) { create(:map) }

    it "returns [map, true] when ID matches private_id" do
      result = controller.send(:load_recent_maps, [ map1.private_id ])
      expect(result.count).to eq 1
      expect(result.first).to eq [ map1, true ]
    end

    it "returns [map, false] when ID matches public_id" do
      result = controller.send(:load_recent_maps, [ map1.public_id ])
      expect(result.count).to eq 1
      expect(result.first).to eq [ map1, false ]
    end

    it "returns empty array for blank input" do
      expect(controller.send(:load_recent_maps, [])).to eq []
      expect(controller.send(:load_recent_maps, nil)).to eq []
    end

    it "skips IDs that don't match any map" do
      result = controller.send(:load_recent_maps, [ "nonexistent" ])
      expect(result).to eq []
    end

    it "preserves input order, mixing private and public IDs" do
      ids = [ map2.public_id, map1.private_id, map3.public_id ]
      result = controller.send(:load_recent_maps, ids)
      expect(result.count).to eq 3
      expect(result[0]).to eq [ map2, false ]
      expect(result[1]).to eq [ map1, true ]
      expect(result[2]).to eq [ map3, false ]
    end

    it "lists a map viewed in both modes once, in rw mode" do
      result = controller.send(:load_recent_maps, [ map1.private_id, map1.public_id ])
      expect(result).to eq [ [ map1, true ] ]
    end

    it "lists a map in rw mode even if the public_id was viewed last" do
      result = controller.send(:load_recent_maps, [ map1.public_id, map2.public_id, map1.private_id ])
      expect(result).to eq [ [ map1, true ], [ map2, false ] ]
    end

    it "skips missing IDs while preserving order of found maps" do
      ids = [ map1.private_id, "nonexistent", map2.public_id ]
      result = controller.send(:load_recent_maps, ids)
      expect(result.count).to eq 2
      expect(result[0]).to eq [ map1, true ]
      expect(result[1]).to eq [ map2, false ]
    end
  end
end
