require "rails_helper"

describe "Map layers" do
  include_context "with an editable map and an overpass stub"

  context "feature listing" do
    before do
      feature
      expect(page).to have_text("Point 'Feature 1' added")
      find(".maplibregl-ctrl-layers").click
    end

    let(:feature) { create(:feature, :point, title: "Feature 1", description: "F1 desc", layer: map.layers.first) }

    it "lists all features" do
      expect(page).to have_text("Feature 1")
    end

    it "updates the list on remote feature changes" do
      layer_item = "#layer-list-#{map.layers.first.id}"
      create(:feature, :point, title: "Feature 2", layer: map.layers.first)
      expect(page).to have_css("#{layer_item} li", text: "Feature 2")
      expect(page).to have_css("#{layer_item} .layer-feature-count", text: "(2)")

      feature.destroy
      expect(page).to have_no_css("#{layer_item} li", text: "Feature 1")
      expect(page).to have_css("#{layer_item} .layer-feature-count", text: "(1)")
    end

    it "flies to feature on click" do
      find("li[data-feature-id='#{feature.id}']").click
      # flyTo is finished when the feature details are shown
      expect(page).to have_text("F1 desc")
      center = page.evaluate_script("[map.getCenter().lng, map.getCenter().lat]")
      expect(center[0]).to be_within(1e-6).of(feature.coordinates[0])
      expect(center[1]).to be_within(1e-6).of(feature.coordinates[1])
    end
  end

  context "layer order" do
    it "shows no layer drag handle with one layer" do
      find(".maplibregl-ctrl-layers").click
      expect(page).to have_css("#layer-list-#{map.layers.first.id}")
      expect(page).to have_no_css(".layer-drag-handle")
    end

    context "with two layers" do
      let(:second) { map.layers.create!(type: "geojson", name: "Second") }
      let(:map_path) do
        create(:feature, :polygon_middle, layer: map.layers.first)
        create(:feature, :polygon_middle, layer: second)
        map.private_map_path
      end

      before { find(".maplibregl-ctrl-layers").click }

      it "moves a layer up with the layer menu" do
        first = map.layers.first
        find("#layer-list-#{second.id} .btn-layer-menu").click
        expect(page).to have_no_css("#layer-list-#{second.id} button.layer-move-down")
        find("#layer-list-#{second.id} button.layer-move-up").click

        expect(page).to have_css("#layers > .layer-item:first-child#layer-list-#{second.id}")
        wait_for { map.reload.layer_order }.to eq [ second.id.to_s, first.id.to_s ]
      end

      it "turns the caret, not the drag handle, on expand" do
        header = "#layer-list-#{second.id} .layer-item-header"
        find("#{header} .layer-name").click
        expect(page).to have_css("#{header} .link > i.bi-caret-down-fill")
        expect(page).to have_css("#{header} .layer-drag-handle i.bi-grip-vertical")
      end

      it "reorders the list and the drawing on a remote change" do
        first = map.layers.first
        expect(page).to have_css(".layer-drag-handle", count: 2)
        map.update!(layer_order: [ second.id.to_s, first.id.to_s ])

        expect(page).to have_css("#layers > .layer-item:first-child#layer-list-#{second.id}")
        order = page.evaluate_script("map.getLayersOrder()")
        expect(order.index("polygon-layer_geojson-source-#{second.id}"))
          .to be > order.index("polygon-layer_geojson-source-#{first.id}")
      end
    end
  end

  context "geojson layer" do
    it "adds a new layer as first layer" do
      find(".maplibregl-ctrl-layers").click
      click_button "Add layer"
      within("#query-dropdown") do
        find("button.dropdown-item", text: "New layer").trigger("click")
      end
      wait_for { Layer.find_by(name: "New layer") }.not_to be_nil
      expect(page).to have_text("New features go to layer New layer")
      expect(map.reload.layers.first.name).to eq "New layer"
    end

    context "with a hidden first layer" do
      let(:first) { map.layers.geojson.first }
      let(:second) { map.layers.find_by(name: "Second") }
      let(:map) do
        create(:map, name: "Layers test").tap do |m|
          create(:layer, map: m, name: "Second")
          m.layers.geojson.first.update!(show: false)
        end
      end

      it "adds new features to the visible layer" do
        find(".mapbox-gl-draw_point").click
        click_coord("#maplibre-map", 50, 50)
        wait_for { Feature.point.last&.layer }.to eq(second)
        expect(page).to have_no_text("is hidden")
      end

      it "offers no hidden layer as active layer" do
        find(".maplibregl-ctrl-layers").click
        expect(page).to have_css("#layer-list-#{second.id}")
        expect(page).to have_no_css("#layer-list-#{first.id} button.layer-active", visible: :all)
      end

      it "warns when all geojson layers are hidden" do
        find(".maplibregl-ctrl-layers").click
        find("#layer-list-#{second.id} button.layer-visibility").click
        wait_for { second.reload.show }.to be(false)
        find(".maplibregl-ctrl-layers").click
        find(".mapbox-gl-draw_point").click
        click_coord("#maplibre-map", 50, 50)
        expect(page).to have_text("is hidden, so the new element is not visible")
      end
    end

    context "with a second layer" do
      let(:map) { create(:map, name: "Layers test").tap { |m| create(:layer, map: m, name: "Second") } }
      let(:second) { map.layers.find_by(name: "Second") }

      it "adds new features to the active layer" do
        find(".maplibregl-ctrl-layers").click
        find("#layer-list-#{second.id} button.layer-active").click
        expect(page).to have_text("New features go to layer Second")
        expect(page).to have_css("#layer-list-#{second.id}.layer-item-active")
        expect(page).to have_no_css("#layer-list-#{second.id} button.layer-active")

        find(".maplibregl-ctrl-layers").click
        find(".mapbox-gl-draw_point").click
        click_coord("#maplibre-map", 50, 50)
        wait_for { Feature.point.last&.layer }.to eq(second)
      end

      it "moves new features to another layer when the active layer gets hidden" do
        first = map.layers.geojson.first
        find(".maplibregl-ctrl-layers").click
        find("#layer-list-#{first.id} button.layer-visibility").click
        expect(page).to have_text("New features go to layer Second")
      end

      it "can delete a geojson layer, but not the last one" do
        first = map.layers.geojson.first
        find(".maplibregl-ctrl-layers").click
        open_layer_menu(first.id)
        accept_alert do
          find("#layer-list-#{first.id} .layer-delete").click
        end
        wait_for { Layer.find(first.id) }.to be_nil
        expect(page).to have_no_css(".layer-delete", visible: true)
      end
    end

    it "can rename a geojson layer" do
      layer = map.layers.geojson.first
      find(".maplibregl-ctrl-layers").click
      open_layer_menu(layer.id)
      find("#layer-list-#{layer.id} .layer-rename").click
      find("#layer-list-#{layer.id} .layer-name-input").send_keys("Trails", :enter)
      wait_for { layer.reload.name }.to eq("Trails")
      expect(page).to have_css(".layer-name", text: "Trails")
    end
  end

  context "overpass layer" do
    let(:map) { create(:map, name: "Layers test").tap { |m| m.layers << layer } }
    let(:layer) { create(:layer, :overpass, name: "opass") }

    before do
      expect_overpass_loaded
      find(".maplibregl-ctrl-layers").click
    end

    it "Shows overpass layer" do
      expect(page).to have_text("opass(1)")
    end

    it "can add overpass layer" do
      expect(page).to have_text("opass")
      click_button "Add layer"
      within("#query-dropdown") do
        find("button.dropdown-item", text: "🚰 Drinking water").trigger("click")
      end
      wait_for { Layer.find_by(name: "🚰 Drinking water") }.not_to be_nil
    end

    it "can edit overpass layer" do
      expect(page).to have_text("opass")
      open_layer_menu(layer.id)
      find(".layer-edit").click
      expect(page).to have_field("overpass-query", with: layer.query)
      fill_in "overpass-query", with: "nwr[highway=bus];out center 1;"
      click_button "Update Layer"
      wait_for { layer.reload.query }.to eq("nwr[highway=bus];out center 1;")
    end

    it "can delete overpass layer" do
      expect(page).to have_text("opass")
      open_layer_menu(layer.id)
      accept_alert do
        find(".layer-delete").click
      end
      wait_for { Layer.find(layer.id) }.to be_nil
    end
  end

  context "raster layer" do
    # a file the test server serves, so that no failed tile request outlives the test
    let(:old_url) { "/logo/pwa/mapforge-logo-pwa-512.png?old={z}/{x}/{y}" }
    let(:new_url) { "/logo/pwa/mapforge-logo-pwa-512.png?new={z}/{x}/{y}" }
    let(:map) { create(:map, name: "Layers test").tap { |m| m.layers << layer } }
    let(:layer) { create(:layer, type: "raster", name: "tiles", query: old_url) }

    def source_url
      page.evaluate_script("map.getSource('raster-source-#{layer.id}')?.tiles?.[0]")
    end

    it "loads the old tiles again on undo of a url change" do
      wait_for { source_url }.to eq(old_url)
      find(".maplibregl-ctrl-layers").click
      open_layer_menu(layer.id)
      find(".layer-edit").click
      find(".raster-url").set(new_url)
      within(".raster-edit") { click_button "Update Layer" }
      wait_for { source_url }.to eq(new_url)
      wait_for { layer.reload.query }.to eq(new_url)

      find("button.maplibregl-ctrl-undo").click
      wait_for { source_url }.to eq(old_url)
      wait_for { layer.reload.query }.to eq(old_url)
    end
  end
end
