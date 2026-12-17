FactoryBot.define do
  factory :layer do
    type { "geojson" }

    trait :with_features do
      after(:create) do |layer|
        create(:feature, :line_string, layer:)
        create(:feature, :point, layer:)
      end
    end

    trait :overpass do
      type { "overpass" }
      query { "nwr[highway=bus_stop];out skel;" }
    end

    trait :wikipedia do
      type { "wikipedia" }
    end
  end
end
