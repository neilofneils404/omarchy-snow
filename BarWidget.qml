import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "SnowModel.js" as SnowModel

BarWidget {
  id: root
  moduleName: "neil.snow"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  readonly property var snowService: (bar && bar.shell && typeof bar.shell.serviceFor === "function")
    ? bar.shell.serviceFor("neil.snow")
    : null

  // Optional standalone preview overrides (used by `omarchy agent look plugin --set ...`
  // when rendering BarWidget.qml outside the running shell without Service.qml).
  property string previewMode: ""
  property string previewPreset: ""
  property string previewLocation: ""
  property string previewTemp: ""
  property string previewDrifts: ""
  property bool previewHasDrifts: false

  property bool popupOpen: false
  function close() {
    popupOpen = false
    locationField.text = ""
    if (snowService) snowService.searchLocations("")
  }

  readonly property string currentMode: snowService ? snowService.mode : (previewMode || "auto")
  readonly property string activePreset: snowService ? snowService.effectivePreset : (previewPreset ? SnowModel.effectivePresetForMode(currentMode, previewPreset, Style.reduceMotion) : "none")
  readonly property bool isSnowing: snowService ? snowService.isSnowing : (activePreset !== "none")
  readonly property bool autoMotionSuppressed: snowService ? snowService.autoMotionSuppressed : (currentMode === "auto" && Style.reduceMotion)
  readonly property bool isManual: currentMode !== "auto" && currentMode !== "off"
  readonly property string currentLayer: snowService ? snowService.snowLayer : "top"
  readonly property string currentDrifts: snowService ? snowService.driftMode : (previewDrifts || "surfaces")
  readonly property bool hasDrifts: snowService ? snowService.hasDrifts : previewHasDrifts
  readonly property real currentOpacity: snowService ? snowService.snowOpacity : 0.85
  readonly property bool refreshEnabled: snowService ? snowService.refreshEnabled : true
  readonly property int refreshMinutes: snowService ? snowService.refreshMinutes : 15
  readonly property bool fetchingWeather: snowService ? (snowService.fetchingWeather || snowService.detectingLocation) : false
  readonly property bool weatherError: snowService ? snowService.weatherError : false
  readonly property var weather: snowService ? snowService.weather : null
  readonly property bool useImperial: snowService ? snowService.useImperial : false
  readonly property bool hasCustomLocation: snowService ? snowService.hasCustomLocation : false
  readonly property string locationName: snowService
    ? (snowService.locationLabel || strings.t("weather.autoLocation"))
    : (previewLocation || strings.t("weather.autoLocation"))
  readonly property string updatedText: snowService ? snowService.lastUpdatedText : ""
  readonly property var searchResults: snowService ? snowService.searchResults : []
  readonly property bool searchingLocation: snowService ? snowService.searchingLocation : false

  readonly property string tempDisplay: {
    if (weather && weather.valid && weather.tempC !== null) {
      var val = useImperial ? weather.tempF : weather.tempC
      return Commons.I18n.formatNumber(val) + (useImperial ? "°F" : "°C")
    }
    return previewTemp
  }

  readonly property string windDisplay: {
    if (!weather || !weather.valid) return ""
    return useImperial
      ? strings.t("weather.windMph").arg(Commons.I18n.formatNumber(weather.windMph))
      : strings.t("weather.windKmh").arg(Commons.I18n.formatNumber(weather.windKmh))
  }

  readonly property string barGlyph: {
    if (currentMode === "off") return "󱓤"
    if (isSnowing) return "󰜗"
    return "󰖘"
  }

  function presetLabel(preset) {
    return strings.t("preset." + (preset || "none"))
  }

  readonly property string statusBadgeText: {
    if (currentMode === "off") return strings.t("status.off")
    if (isManual) return strings.t("status.manual").arg(presetLabel(activePreset))
    if (autoMotionSuppressed) return strings.t("status.reducedMotion")
    if (isSnowing) return strings.t("status.snowing").arg(presetLabel(activePreset))
    if (fetchingWeather && !weather) return strings.t("status.checking")
    if (!refreshEnabled && !weather) return strings.t("status.manualWeather")
    if (weatherError && !weather) return strings.t("status.offline")
    return strings.t("status.clear")
  }

  // Sanitize dynamic text before passing into Omarchy's shared tooltip sink.
  readonly property string safeTooltip: {
    var raw
    if (currentMode === "off") {
      raw = strings.t("tooltip.off")
    } else if (isManual) {
      raw = strings.t("tooltip.manual").arg(presetLabel(activePreset))
    } else if (autoMotionSuppressed) {
      raw = strings.t("tooltip.reducedMotion")
    } else if (isSnowing) {
      raw = strings.t("tooltip.liveSnow").arg(presetLabel(activePreset)).arg(locationName)
    } else if (weather && weather.valid) {
      raw = strings.t("tooltip.liveClear").arg(locationName).arg(tempDisplay || strings.t(weather.conditionKey))
    } else {
      raw = strings.t(refreshEnabled ? "tooltip.autoWaiting" : "tooltip.manualWeather")
    }
    return SnowModel.sanitizeText(raw, 140)
  }

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.barGlyph
    active: root.isSnowing
    activeColor: Commons.Color.accent
    dimmed: root.currentMode === "off"
    tooltipText: root.safeTooltip

    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) {
        if (root.snowService) root.snowService.toggleSnow()
      } else if (mouseButton === Qt.MiddleButton) {
        if (root.snowService) root.snowService.refreshWeather(true)
      } else {
        root.popupOpen = !root.popupOpen
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(316))
    contentHeight: popup.fittedContentHeight(contentColumn.implicitHeight)

    Column {
      id: contentColumn
      width: parent.width
      spacing: Style.space(10)

      // ---- Header row
      Item {
        width: parent.width
        height: Math.max(headerLeft.implicitHeight, refreshBtn.implicitHeight)

        Row {
          id: headerLeft
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(8)

          PlainText {
            text: root.barGlyph
            color: root.isSnowing ? Commons.Color.accent : Commons.Color.popups.text
            font.family: Style.font.family
            font.pixelSize: Style.font.title
            anchors.verticalCenter: parent.verticalCenter
          }

          Column {
            spacing: Style.space(1)
            anchors.verticalCenter: parent.verticalCenter

            PlainText {
              text: strings.t("title")
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }

            PlainText {
              text: root.statusBadgeText
              color: root.isSnowing ? Commons.Color.accent : Commons.Color.muted
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
            }
          }
        }

        Button {
          id: refreshBtn
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          iconText: "󰑐"
          iconSpinning: root.fetchingWeather
          tooltipText: SnowModel.sanitizeText(strings.t("weather.refresh"), 80)
          horizontalPadding: Style.space(8)
          verticalPadding: Style.space(6)
          onClicked: if (root.snowService) root.snowService.refreshWeather(true)
        }
      }

      // ---- Live Weather Card
      BorderSurface {
        width: parent.width
        implicitHeight: weatherCol.implicitHeight + Style.space(16)
        radius: Style.cornerRadius
        color: Style.normalFillFor(Commons.Color.popups.text, Commons.Color.accent)
        borderSpec: Border.controlSpec("normal", Commons.Color.popups.text, Commons.Color.accent)

        Column {
          id: weatherCol
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          anchors.margins: Style.space(10)
          spacing: Style.space(4)

          Item {
            width: parent.width
            height: Math.max(locRow.implicitHeight, tempText.implicitHeight)

            Row {
              id: locRow
              anchors.left: parent.left
              anchors.right: tempText.left
              anchors.rightMargin: Style.space(8)
              anchors.verticalCenter: parent.verticalCenter
              spacing: Style.space(5)

              PlainText {
                text: "󰍎"
                color: Commons.Color.muted
                font.family: Style.font.family
                font.pixelSize: Style.font.bodySmall
                anchors.verticalCenter: parent.verticalCenter
              }

              PlainText {
                width: Math.max(0, locRow.width - Style.space(18))
                text: root.locationName
                color: Commons.Color.popups.text
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                font.bold: true
                elide: Text.ElideRight
                maximumLineCount: 1
                anchors.verticalCenter: parent.verticalCenter
              }
            }

            PlainText {
              id: tempText
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              text: root.tempDisplay
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }
          }

          Item {
            width: parent.width
            height: Math.max(condText.implicitHeight, metaText.implicitHeight)

            PlainText {
              id: condText
              anchors.left: parent.left
              anchors.verticalCenter: parent.verticalCenter
              text: root.weather && root.weather.valid
                ? strings.t(root.weather.conditionKey)
                : (root.fetchingWeather ? strings.t("status.checking") : strings.t(root.refreshEnabled ? "status.offline" : "status.manualWeather"))
              color: Commons.Color.muted
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
            }

            PlainText {
              id: metaText
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              text: {
                if (!root.weather || !root.weather.valid) return ""
                var parts = []
                if (root.weather.snowfallCmH > 0) {
                  parts.push(strings.t("weather.snowRate").arg(Commons.I18n.formatNumber(root.weather.snowfallCmH, 1)))
                }
                if (root.windDisplay) parts.push(root.windDisplay)
                return parts.join(" · ")
              }
              color: Commons.Color.muted
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
            }
          }

          PlainText {
            visible: root.updatedText !== ""
            text: strings.t("weather.updated").arg(root.updatedText)
            color: Commons.Color.muted
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            opacity: 0.8
          }
        }
      }

      // ---- Snowfall Mode Presets (Live + Off + 4 On-Demand Presets)
      Column {
        width: parent.width
        spacing: Style.space(6)

        PlainText {
          text: strings.t("mode.section")
          color: Commons.Color.muted
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }

        Grid {
          width: parent.width
          columns: 3
          columnSpacing: Style.space(6)
          rowSpacing: Style.space(6)

          readonly property real chipWidth: Math.floor((width - columnSpacing * 2) / 3)

          Repeater {
            model: [
              { id: "auto", labelKey: "mode.auto" },
              { id: "off", labelKey: "mode.off" },
              { id: "flurry", labelKey: "mode.flurry" },
              { id: "steady", labelKey: "mode.steady" },
              { id: "heavy", labelKey: "mode.heavy" },
              { id: "blizzard", labelKey: "mode.blizzard" }
            ]

            delegate: Button {
              required property var modelData
              width: parent.chipWidth
              bordered: true
              text: strings.t(modelData.labelKey)
              selected: root.currentMode === modelData.id
              horizontalPadding: Style.space(6)
              verticalPadding: Style.space(6)
              onClicked: if (root.snowService) root.snowService.setMode(modelData.id)
            }
          }
        }
      }

      PanelSeparator {
        width: parent.width
      }

      // ---- Appearance: Layer & Opacity
      Column {
        width: parent.width
        spacing: Style.space(8)

        Item {
          width: parent.width
          height: layerButtons.implicitHeight

          PlainText {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            text: strings.t("layer.label")
            color: Commons.Color.popups.text
            font.family: Style.font.family
            font.pixelSize: Style.font.body
          }

          Row {
            id: layerButtons
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            Button {
              bordered: true
              text: strings.t("layer.top")
              selected: root.currentLayer === "top"
              horizontalPadding: Style.space(10)
              verticalPadding: Style.space(4)
              onClicked: if (root.snowService) root.snowService.setLayer("top")
            }

            Button {
              bordered: true
              text: strings.t("layer.wallpaper")
              selected: root.currentLayer === "wallpaper"
              horizontalPadding: Style.space(10)
              verticalPadding: Style.space(4)
              onClicked: if (root.snowService) root.snowService.setLayer("wallpaper")
            }
          }
        }

        // Snowdrift accumulation mode + quick Melt button when snow has settled
        Item {
          width: parent.width
          height: Math.max(driftLabelRow.implicitHeight, driftButtons.implicitHeight)

          Row {
            id: driftLabelRow
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(4)

            PlainText {
              anchors.verticalCenter: parent.verticalCenter
              text: strings.t("drifts.label")
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.body
            }

            Button {
              visible: root.hasDrifts
              anchors.verticalCenter: parent.verticalCenter
              iconText: ""
              tooltipText: SnowModel.sanitizeText(strings.t("drifts.clear"), 80)
              horizontalPadding: Style.space(5)
              verticalPadding: Style.space(3)
              onClicked: if (root.snowService) root.snowService.clearDrifts()
            }
          }

          Row {
            id: driftButtons
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(4)

            Repeater {
              model: [
                { id: "off", labelKey: "drifts.off" },
                { id: "bottom", labelKey: "drifts.bottom" },
                { id: "surfaces", labelKey: "drifts.surfaces" }
              ]

              delegate: Button {
                required property var modelData
                bordered: true
                text: strings.t(modelData.labelKey)
                selected: root.currentDrifts === modelData.id
                horizontalPadding: Style.space(8)
                verticalPadding: Style.space(4)
                onClicked: if (root.snowService) root.snowService.setDriftMode(modelData.id)
              }
            }
          }
        }

        Column {
          width: parent.width
          spacing: Style.space(2)

          Item {
            width: parent.width
            height: opacityLabel.implicitHeight

            PlainText {
              id: opacityLabel
              anchors.left: parent.left
              text: strings.t("opacity.label")
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.body
            }

            PlainText {
              anchors.right: parent.right
              text: strings.t("opacity.value").arg(Commons.I18n.formatNumber(Math.round(opacitySlider.liveValue * 100)))
              color: Commons.Color.muted
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
            }
          }

          PanelSlider {
            id: opacitySlider
            width: parent.width
            bar: root.bar
            minimum: 0.2
            maximum: 1.0
            step: 0.05
            value: root.currentOpacity
            onMoved: function(v) {
              if (root.snowService) root.snowService.setSnowOpacity(v)
            }
            onReleased: function(v) {
              if (root.snowService) root.snowService.setSnowOpacity(v)
            }
          }
        }

        // Periodic live weather check disclosure & toggle
        Item {
          width: parent.width
          height: Math.max(liveCol.implicitHeight, liveToggle.implicitHeight)

          Column {
            id: liveCol
            anchors.left: parent.left
            anchors.right: liveToggle.left
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(1)

            PlainText {
              text: strings.t("weather.liveCheck")
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.body
            }

            PlainText {
              width: parent.width
              wrapMode: Text.WordWrap
              text: root.refreshEnabled ? strings.t("weather.liveCheckHint").arg(Commons.I18n.formatNumber(root.refreshMinutes)) : strings.t("weather.liveCheckOffHint")
              color: Commons.Color.muted
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
            }
          }

          ToggleSwitch {
            id: liveToggle
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            checked: root.refreshEnabled
            onToggled: if (root.snowService) root.snowService.setRefreshEnabled(!root.refreshEnabled)
          }
        }
      }

      PanelSeparator {
        width: parent.width
      }

      // ---- Optional Location Picker (search any snowy city or reset to Auto/Omarchy Weather)
      Column {
        width: parent.width
        spacing: Style.space(6)

        Row {
          width: parent.width
          spacing: Style.space(6)

          TextField {
            id: locationField
            width: root.hasCustomLocation ? (parent.width - autoLocBtn.implicitWidth - Style.space(6)) : parent.width
            placeholderText: strings.t("location.placeholder")
            verticalPadding: Style.space(5)
            onTextEdited: {
              if (root.snowService) root.snowService.searchLocations(text, true)
            }
            onAccepted: {
              if (root.snowService && root.searchResults.length > 0) {
                root.snowService.setCustomLocation(root.searchResults[0])
                text = ""
              } else if (root.snowService && text.trim() === "") {
                root.snowService.clearCustomLocation()
              }
            }
          }

          Button {
            id: autoLocBtn
            visible: root.hasCustomLocation
            bordered: true
            text: strings.t("location.useAuto")
            horizontalPadding: Style.space(8)
            verticalPadding: Style.space(5)
            anchors.verticalCenter: locationField.verticalCenter
            onClicked: {
              locationField.text = ""
              if (root.snowService) root.snowService.clearCustomLocation()
            }
          }
        }

        PlainText {
          visible: root.searchingLocation
          text: strings.t("location.searching")
          color: Commons.Color.muted
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
        }

        Column {
          width: parent.width
          spacing: Style.space(4)
          visible: root.searchResults.length > 0

          Repeater {
            model: root.searchResults.slice(0, 4)

            delegate: Button {
              required property var modelData
              width: parent.width
              leftAlign: true
              bordered: true
              text: modelData.description ? (modelData.name + " · " + modelData.description) : modelData.name
              horizontalPadding: Style.space(8)
              verticalPadding: Style.space(5)
              onClicked: {
                if (root.snowService) root.snowService.setCustomLocation(modelData)
                locationField.text = ""
              }
            }
          }
        }
      }

      PlainText {
        width: parent.width
        text: strings.t("hint.quickToggle")
        color: Commons.Color.muted
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        horizontalAlignment: Text.AlignHCenter
        opacity: 0.78
      }
    }
  }
}
