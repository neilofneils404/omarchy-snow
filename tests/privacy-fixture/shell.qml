import QtQuick
import Quickshell
import Quickshell.Io

ShellRoot {
  id: root
  property var service: null
  property int stage: 0
  property bool failed: false
  readonly property string home: Quickshell.env("HOME")

  Item { id: host }
  FileView {
    id: requests
    path: root.home + "/curl-requests.log"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
  }
  FileView {
    id: location
    path: root.home + "/.local/state/omarchy/settings/weather.json"
    printErrors: false
  }
  FileView {
    id: slowGeo
    path: root.home + "/slow-geo"
    printErrors: false
  }
  FileView { id: slowWeather; path: root.home + "/slow-weather"; printErrors: false }
  function lines() { return requests.text().trim().split("\n").filter(line => line.length > 0) }
  function verify(condition, msg) {
    if (condition) return true
    root.failed = true
    console.error("PRIVACY FAIL " + msg + " URLs=" + JSON.stringify(root.lines()))
    Qt.quit()
    return false
  }
  function count(expected, label) {
    var urls = root.lines()
    console.log("PRIVACY " + label + " requests=" + urls.length)
    return root.verify(urls.length === expected, label)
  }

  Timer {
    interval: 1000
    repeat: true
    running: !root.failed
    onTriggered: {
      if (root.stage === 0) {
        root.service = Qt.createComponent("file:///work/plugin/Service.qml").createObject(host)
        if (!root.verify(!!root.service, "service construction")) return
      } else if (root.stage === 1) {
        if (!root.verify(root.service._settingsLoaded && root.service._omarchyLocationLoaded && !root.service.refreshEnabled, "persisted off preference")) return
        if (!root.count(0, "startup with opt-out")) return
        root.service.setMode("off")
        root.service.setMode("auto")
        root.service.refreshIfNeeded()
        root.service.refreshWeather()
        root.service.detectLocation()
        root.service.setCustomLocation({name:"Fixture Custom",latitude:11,longitude:22,country:"US"})
      } else if (root.stage === 2) {
        if (!root.count(0, "automatic mode, timer path, directly invoked default, custom location changes")) return
        root.service.clearCustomLocation()
        location.setText(JSON.stringify({name:"Fixture Omarchy",latitude:12,longitude:23,country:"US"}))
      } else if (root.stage === 3) {
        if (!root.verify(root.service.omarchyLocation.name === "Fixture Omarchy", "file watcher updated location")) return
        if (!root.count(0, "follow Omarchy weather file")) return
        root.service.refreshWeather(true)
      } else if (root.stage === 4) {
        if (!root.count(1, "explicit refresh (saved coordinates)")) return
        if (!root.verify(root.lines()[0].includes("latitude=12&longitude=23") && !root.service.refreshEnabled &&
            root.service.weather && root.service.weather.valid, "explicit saved forecast")) return
        location.setText("{}")
      } else if (root.stage === 5) {
        if (!root.verify(!root.service.hasLocationCoords, "missing coordinates after watcher")) return
        if (!root.count(1, "missing location file watcher")) return
        root.service.refreshWeather(true)
      } else if (root.stage === 6) {
        if (!root.count(3, "explicit refresh (IP geolocation + forecast)")) return
        if (!root.verify(root.lines()[1] === "https://geo.omarchy.org/" &&
            root.lines()[2].includes("latitude=46.2&longitude=-72.3") &&
            !root.service.refreshEnabled, "explicit chain alone")) return
        root.service.searchLocations("not an explicit action")
        root.service.searchLocations("Fixture City", true)
      } else if (root.stage === 7) {
        if (!root.count(4, "explicit city search only")) return
        if (!root.verify(root.lines()[3].includes("geocoding-api.open-meteo.com") &&
            root.service.searchResults.length === 1 && !root.service.refreshEnabled, "explicit search response")) return
        root.service.setCustomLocation(root.service.searchResults[0])
        root.service.clearCustomLocation()
        root.service.detectedLocation = null
        slowGeo.setText("1")
      } else if (root.stage === 8) {
        if (!root.count(4, "select and clear city while disabled")) return
        root.service.setRefreshEnabled(true)
      } else if (root.stage === 9) {
        if (!root.count(5, "enabled geolocation starts")) return
        if (!root.verify(root.lines()[4] === "https://geo.omarchy.org/" && root.service.detectingLocation, "in flight")) return
        root.service.setRefreshEnabled(false)
      } else if (root.stage === 13) {
        if (!root.count(5, "disable cancelled geolocation and blocked forecast follow-up")) return
        if (!root.verify(!root.service.refreshEnabled && !root.service.fetchingWeather && !root.service.detectingLocation, "opt-out remains off")) return
        root.service.setCustomLocation({name:"Fixture New", latitude:47, longitude:-79, country:"CA"})
        slowWeather.setText("1")
      } else if (root.stage === 14) {
        if (!root.count(5, "no coordinate transfer after disabled location selection")) return
        root.service.setRefreshEnabled(true)
      } else if (root.stage === 15) {
        if (!root.count(6, "enabled forecast starts")) return
        if (!root.verify(root.lines()[5].includes("latitude=47&longitude=-79") && root.service.fetchingWeather, "forecast in flight")) return
        root.service.searchLocations("Queued City", true)
        root.service.setRefreshEnabled(false)
      } else if (root.stage === 19) {
        if (!root.count(6, "disable cancelled forecast and pending search")) return
        if (!root.verify(!root.service.refreshEnabled && !root.service.fetchingWeather && !root.service.searchingLocation && !root.service.detectingLocation,
                         "all pending work stopped")) return
        console.log("PRIVACY FIXTURE PASS")
        Qt.quit()
      }
      root.stage++
    }
  }
}
