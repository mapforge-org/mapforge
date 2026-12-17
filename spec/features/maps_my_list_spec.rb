require "rails_helper"

# The list content and the filter are server rendered, see the request spec
# spec/requests/maps_controller_spec.rb. Only the delete confirmation needs a browser.
describe "My map list" do
  let(:user) { create(:user) }

  before do
    sign_in(user)
    create(:map, owners: [ user ])
    visit my_path
  end

  it "can delete own map" do
    expect(user.owned_maps.count).to eq 1
    expect(page).to have_css(".map-preview")
    accept_alert do
      find(".map-delete", match: :first).click
    end
    expect(page).not_to have_css(".map-preview")
    expect(user.reload.owned_maps.count).to eq 0
  end

  it "updates the count and the tooltips after a delete" do
    deleted = create(:map, owners: [ user ])
    visit my_path
    expect(page).to have_css("#map-list-count", text: "2 maps")

    accept_alert { find("#map-card-#{deleted.public_id} .map-delete").hover.click }
    expect(page).to have_css("#map-list-count", text: "1 map")
    expect(page).to have_css(".map-card", count: 1)
    expect(page).to have_no_css(".tooltip")

    find("h1", match: :first).hover
    find(".map-card-footer a:not(.map-delete)").hover
    expect(page).to have_css(".tooltip", text: "Copy map")
  end
end
