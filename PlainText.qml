import QtQuick

// Plain-text display helper. Prevents QML Text.AutoText from interpreting
// untrusted network, location, or IPC strings as HTML/rich text.
Text {
  textFormat: Text.PlainText
}
