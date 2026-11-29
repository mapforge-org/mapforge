require "rails_helper"

describe Map do
  subject(:map) { described_class.create_from_file("spec/fixtures/files/mapforge.json") }

  describe "#to_json" do
    it "included properties & layers" do
      expect(map.to_json).to be_a(String)
    end

    it "returns layer summaries without embedded geojson" do
      parsed = JSON.parse(map.to_json)
      expect(parsed).to have_key("properties")
      expect(parsed["layers"]).to be_present
      parsed["layers"].each do |layer|
        expect(layer).to have_key("id")
        expect(layer).not_to have_key("geojson")
      end
    end

    it "embeds layer geojson when include_features is true (re-importable export)" do
      parsed = JSON.parse(map.to_json(include_features: true))
      expect(parsed["layers"]).to be_present
      layer_with_features = parsed["layers"].find { |l| l.dig("geojson", "features").present? }
      expect(layer_with_features).to be_present
      # MapLibre's promoteId:'id' reads the id from properties
      expect(layer_with_features["geojson"]["features"].map { |f| f["properties"]["id"] }).to all(be_present)
    end
  end

  describe ".create_from_file" do
    it "restores the layer flags of an export" do
      map.layers.first.update!(show: false, heatmap: true, cluster: true)
      file = Tempfile.new([ "export", ".json" ])
      file.write(map.to_json(include_features: true))
      file.close

      layer = described_class.create_from_file(file.path).layers.first
      expect(layer.show).to be false
      expect(layer.heatmap).to be true
      expect(layer.cluster).to be true
    end
  end

  describe "#to_gpx" do
    it "exports one track per linestring" do
      map = create(:map, features: [
        create(:feature, :line_string, coordinates: [ [ 11.041, 49.481 ], [ 11.056, 49.463 ] ]),
        create(:feature, :line_string, coordinates: [ [ 11.056, 49.463 ], [ 11.061, 49.450 ] ])
      ])
      expect(map.to_gpx.to_s.scan(/<trk>/i).size).to eq(2)
    end
  end

  describe "#features_count" do
    it "sums up feature count of all layers" do
      expect(map.features_count).to eq(6)
    end
  end

  describe "validations" do
    context "when map with same public_id already exists" do
      before { create(:map, public_id: "frontpage") }

      it "raises error" do
        expect { create(:map, public_id: "frontpage") }
          .to raise_error(Mongoid::Errors::Validations, /public_id already taken/)
      end
    end

    it "rejects unknown permission values" do
      expect(build(:map, view_permission: "public")).not_to be_valid
      expect(build(:map, edit_permission: "listed")).not_to be_valid
    end
  end

  describe "#properties" do
    context "when map has no center defined" do
      before do
        create(:feature, :point_with_elevation, layer: map.layers.first)
        create(:feature, :polygon_middle, layer: map.layers.first)
        create(:feature, :line_string, layer: map.layers.first)
      end

      let(:map) { create(:map, center: nil) }

      it "sets default center to midpoint of all features" do
        expect(map.properties[:default_center]).to eq [ 11.0670007125, 49.4592973375 ]
      end

      it "recalculates the cached default center after a feature change" do
        allow(Rails).to receive(:cache).and_return(ActiveSupport::Cache::MemoryStore.new)
        before = map.properties[:default_center]
        create(:feature, :point, layer: map.layers.first, geometry: { "type" => "Point", "coordinates" => [ 0, 0 ] })
        expect(map.reload.properties[:default_center]).not_to eq before
      end
    end

    context "when map has no features" do
      let(:map) { create(:map, center: nil, zoom: nil) }

      it "leaves the view defaults empty, so the caller falls back to the client view" do
        expect(map.properties[:default_center]).to be_nil
        expect(map.properties[:default_zoom]).to be_nil
      end
    end

    context "when map has no zoom defined" do
      let(:map) { create(:map, zoom: nil) }
      let(:layer) { map.layers.first }

      it "sets default zoom to 10 on single point" do
        create(:feature, :point, layer: layer)
        expect(map.properties[:default_zoom]).to eq 10
      end

      it "sets default zoom to 16" do
        create(:feature, :line_string, coordinates: [ [ 11.067, 49.459 ], [ 11.077, 49.459 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 16
      end

      it "sets default zoom to 14" do
        create(:feature, :line_string, layer: layer)
        expect(map.properties[:default_zoom]).to eq 14
      end

      it "sets default zoom to 12" do
        create(:feature, :line_string, coordinates: [ [ 11.067, 49.459 ], [ 11.177, 49.459 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 12
      end

      it "sets default zoom to 10" do
        create(:feature, :line_string, coordinates: [ [ 11.067, 49.459 ], [ 11.177, 49.359 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 10
      end

      it "sets default zoom to 9" do
        create(:feature, :line_string, coordinates: [ [ 10.067, 49.459 ], [ 11.377, 49.259 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 9
      end

      it "sets default zoom to 8" do
        create(:feature, :line_string, coordinates: [ [ 10.067, 49.459 ], [ 11.477, 49.159 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 8
      end

      it "sets default zoom to 6" do
        create(:feature, :line_string, coordinates: [ [ 7.067, 49.459 ], [ 11.477, 49.159 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 6
      end

      it "sets default zoom to 4" do
        create(:feature, :line_string, coordinates: [ [ 7.067, 40.459 ], [ 11.477, 49.159 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 4
      end

      it "sets default zoom to 2" do
        create(:feature, :line_string, coordinates: [ [ 1.067, 49.459 ], [ 31.177, 49.459 ] ], layer: layer)
        expect(map.properties[:default_zoom]).to eq 2
      end
    end

    context "with base_map" do
      let(:map) { create(:map, base_map: "quatsch") }

      it "returns default_base_map when map is not found" do
        expect(map.properties[:base_map]).to eq "test"
      end

      it "returns default_base_map when maptiler key is not set" do
        map.update(base_map: Map::MAPTILER_MAPS.first)
        expect(map.properties[:base_map]).to eq "test"
      end

      it "returns default_base_map when protomaps key is not set" do
        map.update(base_map: Map::PROTOMAPS_MAPS.first)
        expect(map.properties[:base_map]).to eq "test"
      end

      it "returns the protomaps map when protomaps key is set" do
        allow(ENV).to receive(:[]).and_call_original
        allow(ENV).to receive(:[]).with("PROTOMAPS_KEY").and_return("secret")
        map.update(base_map: Map::PROTOMAPS_MAPS.first)
        expect(map.properties[:base_map]).to eq Map::PROTOMAPS_MAPS.first
      end

      it "returns default_base_map when thunderforest key is not set" do
        map.update(base_map: Map::THUNDERFOREST_MAPS.first)
        expect(map.properties[:base_map]).to eq "test"
      end

      it "returns the thunderforest map when thunderforest key is set" do
        allow(ENV).to receive(:[]).and_call_original
        allow(ENV).to receive(:[]).with("THUNDERFOREST_KEY").and_return("secret")
        map.update(base_map: Map::THUNDERFOREST_MAPS.first)
        expect(map.properties[:base_map]).to eq Map::THUNDERFOREST_MAPS.first
      end
    end
  end

  describe ".zoom_for_distance" do
    it "returns the default zoom for a single point" do
      expect(described_class.zoom_for_distance(0)).to eq Map::DEFAULT_ZOOM
    end

    it "returns a city level zoom for a short distance" do
      expect(described_class.zoom_for_distance(10)).to eq 12
    end

    it "returns the widest zoom for a continental distance" do
      expect(described_class.zoom_for_distance(3000)).to eq 2
    end
  end

  describe ".coarse_center" do
    it "rounds to about 11km, so the stored region names no person" do
      expect(described_class.coarse_center([ 11.0776, 49.4471 ])).to eq [ 11.1, 49.4 ]
    end

    it "returns nil when there is no center" do
      expect(described_class.coarse_center(nil)).to be_nil
    end
  end

  describe "#clone_with_layers" do
    it "returns a clone with cloned layers" do
      clone = subject.clone_with_layers

      expect(clone.id).not_to eq subject.id
      expect(clone.layers.count).to eq 3
      expect(clone.layers.first.id).not_to eq(subject.layers.first.id)
      expect(clone.features.count).to eq 6
      expect(clone.features.map(&:id)).not_to match_array(subject.features.map(&:id))
    end

    it "keeps the layer order" do
      subject.update!(layer_order: subject.layers.reverse.map { |l| l.id.to_s })
      clone = subject.clone_with_layers

      expect(clone.reload.ordered_layers.map(&:name)).to eq subject.ordered_layers.map(&:name)
      expect(clone.layer_order).to eq clone.ordered_layers.map { |l| l.id.to_s }
    end
  end

  describe "#ordered_layers" do
    it "puts the listed layers first and keeps created_at order for the others" do
      first, second, third = subject.layers.to_a
      subject.update!(layer_order: [ third.id.to_s, "deleted" ])

      expect(subject.ordered_layers).to eq [ third, first, second ]
      expect(JSON.parse(subject.to_json)["layers"].pluck("id")).to eq [ third, first, second ].map { |l| l.id.to_s }
    end
  end

  describe 'multi-owner support' do
    let(:user1) { create(:user) }
    let(:user2) { create(:user) }
    let(:map) { create(:map, owners: [ user1 ]) }

    describe '#owned_by?' do
      it 'returns true for owners' do
        expect(map.owned_by?(user1)).to be true
      end

      it 'returns false for non-owners' do
        expect(map.owned_by?(user2)).to be false
      end
    end

    describe '#add_owner' do
      it 'adds a new owner' do
        expect { map.add_owner(user2) }.to change { map.owners.count }.by(1)
      end

      it 'is idempotent' do
        map.add_owner(user2)
        expect { map.add_owner(user2) }.not_to change { map.owners.count }
      end
    end

    describe '#remove_owner' do
      it 'removes an owner' do
        map.add_owner(user2)
        expect { map.remove_owner(user2) }.to change { map.owners.count }.by(-1)
      end

      it 'allows removing last owner (for anonymous maps)' do
        expect { map.remove_owner(user1) }.to change { map.owners.count }.by(-1)
        expect(map.owners).to be_empty
      end
    end

    describe 'anonymous maps' do
      it 'allows maps without owners' do
        map = create(:map)
        map.owners.clear
        expect(map.owners).to be_empty
        expect(map).to be_valid
      end
    end
  end
end
