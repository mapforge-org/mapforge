require "rails_helper"

# The filter results themselves are server rendered, see the request spec
# spec/requests/maps_controller_spec.rb. This file only covers the parts that
# need a browser: the live broadcast and the Stimulus filter controls.
describe "Public map list" do
  let(:maps) { create_list(:map, 3, view_permission: "listed") }

  before do
    maps
    visit maps_path
  end

  it "receives broadcasts for map changes" do
    # page is already loaded
    expect(page).to have_selector(:xpath, "//a[@href='/m/#{maps[0].public_id}']")
    expect(page).to have_css("turbo-cable-stream-source[connected]", visible: :all)
    new_map = create(:map, name: "broadcast", view_permission: "listed")

    expect(page).to have_selector(:xpath, "//a[@href='/m/#{new_map.public_id}/broadcast']")
  end

  it "removes a map from the open page when it is no longer listed" do
    expect(page).to have_css("turbo-cable-stream-source[connected]", visible: :all)
    expect(page).to have_css(".map-preview", count: 3)
    maps[0].update!(view_permission: "link")
    expect(page).to have_css(".map-preview", count: 2)
  end

  it "shows the list and closes the map channel on 'back' from a map" do
    find("#sortDropdown").click
    find("a[data-maps-sort-param='created_at']").click
    expect(page).to have_current_path(/sort=created_at/)
    find(".map-preview a", match: :first).click
    expect_map_loaded

    page.go_back
    expect(page).to have_css(".map-preview", count: 3)
    expect(page).to have_no_css("#maplibre-map")
    channels = page.evaluate_async_script(<<~JS)
      import('channels/consumer').then(m =>
        arguments[0](m.default.subscriptions.subscriptions.map(s => JSON.parse(s.identifier).channel)))
    JS
    expect(channels).not_to include("MapChannel")
  end

  context "filter list" do
    let(:maps) {
      [ create(:map, name: "Map1", view_permission: "listed"),
        create(:map, name: "Map2", view_permission: "listed") ]
    }

    it "searches on enter and clears the filter again" do
      fill_in "search", with: "Map1"
      find_field("search").send_keys(:enter)

      expect(page).to have_selector(".map-preview", count: 1)
      expect(page).to have_text("Map1")
      find("button[aria-label='Clear filter']").click
      expect(page).to have_selector(".map-preview", count: 2)
    end

    it "narrows the tag proposals while typing and filters by the picked tag" do
      Tag.seed_standard
      maps[0].update!(tag_keys: [ "hike" ])
      visit maps_path

      find("#tag-filter").send_keys("hi")
      expect(page).to have_selector(".tag-menu button", count: 1)
      expect(page).to have_selector(".map-preview", count: 2)
      find(".tag-menu button", text: "Hike").click
      expect(page).to have_selector(".map-preview", count: 1)
      expect(page).to have_no_selector(".tag-menu")
      expect(find_field("tag-filter").value).to eq "Hike"
      expect(page).to have_current_path(/tag=Hike/)
    end

    it "offers the tags behind an icon button on narrow screens, and removes a picked tag on a second pick" do
      Tag.seed_standard
      maps[0].update!(tag_keys: [ "hike" ])
      page.current_window.resize_to(800, 860)
      visit maps_path

      expect(page).to have_no_field("tag-filter")
      find(".list-tag-toggle").click
      find(".tag-menu button", text: "Hike").click
      expect(page).to have_selector(".map-preview", count: 1)
      expect(page).to have_css(".list-tag-toggle.active")

      find(".list-tag-toggle").click
      find(".tag-menu button.fw-bold", text: "Hike").click
      expect(page).to have_selector(".map-preview", count: 2)
      expect(page).to have_no_css(".list-tag-toggle.active")
    end
  end
end
