# Bauen und Testen ohne Xcode-Oberfläche. Simulator-Builds laufen ohne Signieren.
PROJECT := Cockpit.xcodeproj
SCHEME := Cockpit
BUILD_NUMBER ?= 1
# Letztes verfügbare iPhone laut simctl, also eines mit dem neuesten iOS (die App braucht
# iOS 26.1; auf CI-Runnern verlässlicher als -showdestinations); per DESTINATION=… überschreibbar.
SIMULATOR_ID = $(shell xcrun simctl list devices available | grep -E '^ +iPhone' | tail -1 | grep -oE '[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}')
DESTINATION ?= platform=iOS Simulator,id=$(SIMULATOR_ID)

XCODEBUILD = xcodebuild -project $(PROJECT) -scheme $(SCHEME) -destination '$(DESTINATION)' \
	-derivedDataPath build CODE_SIGNING_ALLOWED=NO CURRENT_PROJECT_VERSION=$(BUILD_NUMBER)

.PHONY: project build mac test shared-test clean

project:
	xcodegen generate

build: project
	$(XCODEBUILD) build

# macOS-App (Mac Catalyst) ohne Signieren.
mac: project
	xcodebuild -project $(PROJECT) -scheme $(SCHEME) -destination 'platform=macOS,variant=Mac Catalyst' \
		-derivedDataPath build CODE_SIGNING_ALLOWED=NO CURRENT_PROJECT_VERSION=$(BUILD_NUMBER) build

test: project shared-test
	$(XCODEBUILD) test
	$(subst -scheme $(SCHEME),-scheme Widgets,$(XCODEBUILD)) build

# Logik in CockpitShared ohne Simulator (läuft auch unter Linux).
shared-test:
	cd Shared && swift test

clean:
	rm -rf build $(PROJECT)
