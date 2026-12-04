# SPDX-License-Identifier: MIT

# List Flutter SDK recipes and their descriptions.
default:
    @just --list flutter

# Build the engine page the SDK loads into its web view, and the web's strings, into the package's assets.
[working-directory('../ui')]
page:
    npx vp build --mode native
    rm -rf ../flutter/packages/embeddablecut/assets/editor
    mkdir -p ../flutter/packages/embeddablecut/assets/editor
    cp -r dist/native/. ../flutter/packages/embeddablecut/assets/editor/
    cd ../flutter/packages/embeddablecut && node tool/make_strings.mjs

# Analyze and test the SDK package (needs `just flutter page` once).
[working-directory('../flutter/packages/embeddablecut')]
check:
    flutter pub get
    flutter analyze --no-pub
    flutter test --no-pub
    dart format --output=none --set-exit-if-changed lib test

# Run the example host app on a device: `just flutter run linux`, or an emulator id.
[working-directory('../flutter/example')]
run device *args:
    flutter run -d {{ device }} {{ args }}
