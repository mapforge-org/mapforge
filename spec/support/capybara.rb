require "capybara/cuprite"

# == Configure Capybara
Capybara.configure do |config|
  config.default_max_wait_time = 30
  config.match = :one
  config.ignore_hidden_elements = true
  config.visible_text_only = true
  config.disable_animation = true
  config.default_selector = :css
  config.server_port = 7787 + ENV.fetch("TEST_ENV_NUMBER", "0").to_i
end

# == Register Capybara Drivers

Capybara.register_driver(:cuprite) do |app|
  Capybara::Cuprite::Driver.new(app, window_size: [ 1024, 860 ],
    headless: "new",
    # The first browser call of a process launches Chrome. On the CI runner both parallel
    # processes launch it at once, and a cold start then took longer than 30 seconds.
    process_timeout: 60,
    # One limit for every browser call, the default of 5 seconds is too short on a loaded machine:
    # * Every example resets the browser, so the next one waits for a fresh tab. parallel_rspec runs
    #   two browsers, and then Ferrum::NoSuchTargetError fails the example before it starts.
    # * visit waits until every request of the page completes. A map page in rw mode loads more
    #   than 100 modules.
    timeout: 30,
    js_errors: true,
    # Specs must not depend on the network. Chrome resolves no host but the Capybara server,
    # so a slow CDN cannot time out a spec. CapybaraMock intercepts before name resolution,
    # so stub_request still answers external urls. See spec/features/network_isolation_spec.rb
    browser_options: { "no-sandbox": nil,
                      # MapLibre needs WebGL2. Without a GPU, as on the CI runner, Chrome > 137
                      # only offers software WebGL (SwiftShader) with this flag.
                      "enable-unsafe-swiftshader": nil,
                      "host-resolver-rules": "MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
                      "download.default_directory": Capybara.save_path })
end

# Cuprite's reset disposes the browser context, and Chrome's HTTP cache with it, so every example
# downloaded the 100+ modules of a map page again. Swap only the page instead: a new page drops
# its request handlers (CapybaraMock), headers and scripts, while the context keeps the cache.
# Cookies and storage live in the context, so clear them explicitly.
module CupriteKeepCacheOnReset
  STORAGE_TYPES = "local_storage,session_storage,indexeddb,service_workers,cache_storage"

  private

  def reset_browser
    return super unless reusable_context?

    context = browser.default_context
    old_page = @current_page
    origin = context.target(old_page.target_id).url.to_s[%r{\Ahttps?://[^/]+}]
    old_page.command("Storage.clearDataForOrigin", origin:, storageTypes: STORAGE_TYPES) if origin
    context.cookies.clear
    # The new page hides the old one, and Chrome then aborts a running Turbo view transition with
    # an InvalidStateError. Cuprite raises page errors into the main thread, so that error failed
    # the reset of an example that passed. Mute the old page before it gets hidden.
    old_page.command("Runtime.disable")
    @windows.clear
    @settings.reset
    forget_page
    # browser.page always returns the context's first target, which is about to close.
    context.instance_variable_set(:@default_target, context.create_target)
    current_page
    # Unlike old_page.close, this drops the page from browser.targets at once, see reusable_context?
    context.close_target(old_page.target_id)
  # Cuprite restarts a dead browser only in its own reset, so without this the example
  # that killed Chrome fails every example after it too.
  rescue Ferrum::DeadBrowserError
    super
  end

  def reusable_context?
    browser.targets.values.select(&:page?).map(&:id) == [ @current_page&.target_id ]
  end
end
Capybara::Cuprite::Driver.prepend(CupriteKeepCacheOnReset)

# https://github.com/rubycdp/cuprite
Capybara.javascript_driver = :cuprite

Capybara.default_driver = Capybara.javascript_driver
Capybara::Screenshot.autosave_on_failure = true
# capybara-screenshot 1.0.27 calls driver.render, which Cuprite 0.21 removed
Capybara::Screenshot.register_driver(:cuprite) { |driver, path| driver.save_screenshot(path, full: true) }
Capybara.save_path = Rails.root.join("tmp/capybara_downloads")

# Start Puma silently
# Capybara's default of 4 threads queues the module requests of a map page
Capybara.server = :puma, { Silent: true, Threads: "0:8" }

# Chrome derives Accept-Language/navigator.language from the OS locale (LANG/LC_ALL),
# not from --lang, so tests would otherwise depend on the machine's locale.
# Every example gets a new page, so this must be reapplied every example.
RSpec.configure do |config|
  config.before(:each, type: :feature) do
    # headers.set changes only the request header, not navigator.language
    page.driver.browser.network.emulate(accept_language: "en-US,en")
  end
end
