require "rails_helper"

describe "Map import" do
  include_context "with an editable map and an overpass stub"

  before do
    find(".maplibregl-ctrl-layers").click
  end

  it "narrows the file picker per import entry" do
    click_button "Import"
    within("#import-dropdown") do
      find("button.dropdown-item", text: "Images and photos").trigger("click")
    end
    expect(page.evaluate_script("document.querySelector('#fileInput').accept")).to eq "image/*"

    click_button "Import"
    within("#import-dropdown") do
      find("button.dropdown-item", text: "Map data").trigger("click")
    end
    expect(page.evaluate_script("document.querySelector('#fileInput').accept"))
      .to eq ".gpx,.kml,.kmz,.geojson,.json,.umap"
  end

  it "import geojson" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "features.geojson"))
    expect(page).to have_text("(3)")
    expect(page).to have_text("Import1")
    expect(map.reload.features.count).to eq 3
  end

  it "import Mapbox simplestyle geojson" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "simplestyle.geojson"))
    wait_for { map.reload.features.first&.properties }.to include(
      "description" => "Simplestyle text", "marker-color" => "#312e81", "marker-size" => "large", "marker-symbol" => 5)
  end

  it "import mapforge json" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "mapforge.json"))
    expect(page).to have_text("(3)")
    expect(map.reload.layers.count).to eq 4 # 1 default + 3 imported
    expect(map.reload.features.count).to eq 6
    expect(map.layers.overpass.count).to eq 1
    expect(map.layers.find_by(name: "TestLayer 2").show).to be false
    # expect(map.reload.center).to eq [ 11.07338990801668, 49.44765470337188 ]
    expect(map.zoom).to eq "14.6"
    expect(map.bearing).to eq "50.4"
    # an existing map name is kept, the imported one is ignored
    expect(map.name).to eq "Layers test"
  end

  context "with kml import" do
    before do
      page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
      attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "madeira.kml"))
      expect(page).to have_text("Unbenannte Ebene(2)")
    end

    it "imports the kml layer and features" do
      expect(map.reload.layers.count).to eq 2 # 1 default + 1 folder
      expect(map.features.count).to eq 2
    end

    it "imports point style and properties" do
      point = map.features.find { |f| f.geometry["type"] == "Point" }
      expect(point.properties["title"]).to eq "Cristiano Ronaldo Statue"
      # the KML color ff589d0f is aabbggrr, and it sits in the "normal" pair of a StyleMap
      expect(point.properties["marker-color"]).to eq "#0f9d58"
      # the style id icon-1599-... names the G**gle icon, the href is a blank pin for all of them
      expect(point.properties["marker-symbol"]).to eq "/icon-sets/pinhead/obelisk_on_plinth.png"
      # a pinhead icon is white, so it needs a white border to stand out from the marker color
      expect(point.properties["stroke"]).to eq "#ffffff"
      expect(point.properties["marker-size"]).to eq 13
      # <LabelStyle><scale>0</scale> hides the label
      expect(point.properties["label"]).to be_nil
      expect(point.properties["description"]).to include("Statue am Hafen von Funchal")
      expect(point.properties["Kategorie"]).to eq "Sehenswürdigkeit"
    end

    it "imports line style" do
      line = map.features.find { |f| f.geometry["type"] == "LineString" }
      expect(line.properties["stroke"]).to eq "#000000"
      expect(line.properties["stroke-width"]).to eq 1.2
    end
  end

  it "import kml document data" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "madeira.kml"))
    expect(page).to have_text("Unbenannte Ebene(2)")
    # an existing map name is kept, the imported one is ignored
    expect(map.reload.name).to eq "Layers test"
    expect(map.description).to eq "Reisekarte Madeira\nStand 2024"
    # from <LookAt>
    expect(map.bearing).to eq "20"
    expect(map.pitch).to eq "30"
  end

  context "with kmz import" do
    before do
      page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
      attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "madeira.kmz"))
      expect(page).to have_text("Unbenannte Ebene(5)")
    end

    it "imports the layer and features" do
      expect(map.reload.layers.count).to eq 2
      expect(map.features.map { |f| f.properties["title"] })
        .to contain_exactly("Cristiano Ronaldo Statue", "Miradouro do Cabo Girão", "Pico Ruivo", "Porto Moniz",
                            "Levada do Caldeirão Verde")
    end

    it "keeps the pinhead symbol of a known icon id" do
      statue = map.reload.features.find { |f| f.properties["title"] == "Cristiano Ronaldo Statue" }
      expect(statue.properties["marker-symbol"]).to eq "/icon-sets/pinhead/camera.png"
      # the packed image is not uploaded
      expect(statue.properties["marker-image-url"]).to be_nil
    end

    it "imports the plain pin as pin shape" do
      pin = map.reload.features.find { |f| f.properties["title"] == "Miradouro do Cabo Girão" }
      expect(pin.properties["marker-shape"]).to eq "pin"
      expect(pin.properties["marker-symbol"]).to be_nil
      expect(pin.properties["marker-image-url"]).to be_nil
      # a KMZ export leaves <IconStyle><color> out, the color comes from the style id
      expect(pin.properties["marker-color"]).to eq "#0288d1"
      expect(pin.properties["stroke"]).to eq "#ffffff"
      expect(pin.properties["marker-size"]).to eq 13
    end

    it "draws a packed icon with <IconStyle><color> on a circle in that color" do
      tinted = map.reload.features.find { |f| f.properties["title"] == "Pico Ruivo" }
      expect(tinted.properties["marker-symbol"]).to start_with "/image/"
      expect(tinted.properties["marker-image-url"]).to be_nil
      expect(tinted.properties["marker-color"]).to eq "#0f9d58"
      expect(tinted.properties["stroke"]).to eq "#ffffff"
      expect(tinted.properties["marker-size"]).to eq 13
    end

    it "imports a packed icon without a color as image" do
      photo = map.reload.features.find { |f| f.properties["title"] == "Porto Moniz" }
      expect(photo.properties["marker-symbol"]).to be_nil
      expect(photo.properties["marker-image-url"]).to start_with "/icon/"
      expect(photo.properties["marker-color"]).to eq "transparent"
      # the mapforge default size for an icon
      expect(photo.properties["marker-size"]).to eq 20
    end
  end

  it "import kml with MultiGeometry placemarks" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "multigeometry.kml"))
    # 2 lines of one placemark merge into one MultiLineString, the mixed placemark splits in two
    expect(page).to have_text("Routen(3)")
    wait_for { map.reload.features.count }.to eq 3
    expect(map.features.map { |f| f.geometry["type"] })
      .to contain_exactly("MultiLineString", "Point", "LineString")
  end

  it "import kml without folder" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "point.kml"))
    wait_for { map.reload.features.count }.to eq 1
    # placemarks outside a folder land in the default layer
    expect(map.layers.count).to eq 1
    expect(map.features.first.properties["title"]).to eq "KML Point"
  end

  it "imports the stock paddles of google earth as pin" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "earth_paddles.kml"))
    wait_for { map.reload.features.count }.to eq 2
    circle = map.features.find { |f| f.properties["title"] == "Yellow circle" }
    expect(circle.properties).to include("marker-shape" => "pin", "marker-color" => "#fff76a",
                                         "marker-symbol" => "/icon-sets/pinhead/circle.png")
    expect(circle.properties["marker-image-url"]).to be_nil
    letter = map.features.find { |f| f.properties["title"] == "Letter A" }
    expect(letter.properties).to include("marker-color" => "#ff766a", "marker-symbol" => "/icon-sets/pinhead/a.png")
  end

  it "keeps the elevation of GPX segments separate across a gap" do
    result = page.evaluate_async_script(<<~JS)
      const done = arguments[0]
      const xml = `<gpx version="1.1" creator="test"><trk>
        <trkseg>
          <trkpt lon="0" lat="0"><ele>0</ele></trkpt>
          <trkpt lon="0.001" lat="0"/>
          <trkpt lon="0.002" lat="0"><ele>20</ele></trkpt>
        </trkseg>
        <trkseg/>
        <trkseg>
          <trkpt lon="1" lat="1"><ele>80</ele></trkpt>
          <trkpt lon="1" lat="1"><ele>100</ele></trkpt>
        </trkseg>
        <trkseg>
          <trkpt lon="70" lat="0"><ele>500</ele></trkpt>
          <trkpt lon="70.001" lat="0"><ele>490</ele></trkpt>
        </trkseg>
      </trk></gpx>`
      Promise.all([import('maplibre/import/kml'), import('maplibre/feature/track_profile')])
        .then(async ([{ importFile }, { trackProfile }]) => {
          const { features } = await importFile('gpx', xml)
          const profile = trackProfile(features[0])
          done(profile && [profile.eles, Math.round(profile.total), profile.gain, profile.loss])
        }).catch(error => done(String(error)))
    JS
    expect(result).to eq [ [ 0, 10, 20, nil, 500, 490 ], 334, 20, 10 ]
  end

  it "import gpx" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "track.gpx"))
    wait_for { map.reload.features.count }.to eq 2
    expect(map.layers.count).to eq 1
    expect(map.features.map { |f| f.properties["title"] }).to contain_exactly("Funchal", "Levada walk")
    expect(map.features.find { |f| f.geometry["type"] == "Point" }.properties["description"])
      .to eq "Start of the track"
  end

  context "with style attributes of other apps" do
    def import(file)
      page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
      attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", file))
    end

    # Map#features memoizes the layer ids, which reload keeps
    def features = Map.find(map.id).features
    def props(title) = features.find { |f| (f.properties["title"] || f.properties["name"]) == title }.properties

    it "converts uMap geojson" do
      import("umap.geojson")
      wait_for { features.count }.to eq 3
      expect(props("uMap point")).to include(
        "label" => "uMap point", "marker-color" => "#8b0000", "marker-image-url" => start_with("data:image/png"),
        "description" => "See [the site](https://example.com) ![](https://example.com/a.jpg)")
      expect(props("uMap line")).to include("stroke" => "#00ff00", "stroke-width" => 6, "stroke-dasharray" => true)
      expect(props("uMap polygon")).to include("stroke" => "#0000ff", "fill" => "#ff0000", "fill-opacity" => 0.5)
      expect(features.map(&:properties)).to all(satisfy { |p| (p.keys & %w[_umap_options name]).empty? })
    end

    it "imports a uMap backup with its layers" do
      import("backup.umap")
      wait_for { features.count }.to eq 2
      expect(map.reload.layers.find_by(name: "Hidden layer").show).to be false
      expect(map.layers.find_by(name: "Visible layer").show).to be true
      expect(props("Inherited color")).to include("stroke" => "#123456")
      expect(props("Map color")).to include("marker-color" => "#ffd700")
      expect(props("Map color")).not_to have_key("marker-shape")
      expect(map.description).to eq "A [link](https://example.com)"
      expect(map.zoom).to eq "13"
    end

    it "converts the description syntax of a uMap gpx export" do
      import("umap.gpx")
      wait_for { features.count }.to eq 2
      expect(props("uMap waypoint")["description"]).to eq "See [the site](https://example.com)"
    end

    it "converts Leaflet style keys" do
      import("leaflet.geojson")
      wait_for { features.count }.to eq 2
      expect(props("Leaflet polygon")).to include("stroke" => "#0000ff", "stroke-width" => 3,
                                                 "fill" => "#0000ff", "fill-opacity" => 0.2)
      expect(props("Leaflet polygon")).not_to include("color", "weight")
      expect(props("Leaflet point")).to include("marker-color" => "#ff8800", "marker-opacity" => 0.5)
    end

    it "converts OsmAnd and Garmin gpx colors" do
      import("osmand.gpx")
      wait_for { features.count }.to eq 2
      expect(props("OsmAnd track")).to include("stroke" => "#ff0000", "stroke-opacity" => 0.5, "stroke-width" => 6)
      expect(props("OsmAnd track")).not_to include("osmand_color", "osmand_width")
      expect(props("Garmin track")).to include("stroke" => "#808000")
      expect(props("Garmin track")).not_to include("gpxx_DisplayColor", "gpxx_TrackExtension")
    end
  end

  it "import image" do
    page.driver.execute_script("document.querySelector('#fileInput').classList.remove('hidden')")
    attach_file("fileInput", Rails.root.join("spec", "fixtures", "files", "image_with_exif.jpg"))
    click_button "Yes"
    wait_for { map.reload.features.count }.to eq 1
    # flyTo is finished when the feature details are shown
    expect(page).to have_text("Details")
    # flyToFeature() after async image upload doesn't complete in headless test env
    # expect(page.evaluate_script("[map.getCenter().lng.toFixed(4), map.getCenter().lat.toFixed(4)].toString()"))
    #   .to eq("9.9749,53.5445")
    expect(map.features.first.image.public_id).to match(/image_with_exif-\d+.webp/)
    expect(map.features.first.geometry["coordinates"]).to eq([ 9.9749, 53.5445 ])
  end
end
