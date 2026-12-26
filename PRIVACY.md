# Privacy Policy — Pure Sudoku

**Effective Date:** December 5, 2026  
**Developer:** Trishul Developers (`com.trishul.sudoku`)

## Summary

Pure Sudoku is designed from the ground up to be **100% offline, ad-free, and private**. We do not collect, transmit, sell, or share any personal or device data.

## Information We Collect

**None.** Pure Sudoku does not collect, store on external servers, or transmit:

- Personal information (name, email address, phone number, or account credentials)
- Location data, device identifiers, advertising IDs, or IP addresses
- Usage analytics, crash telemetry, or gameplay history

## Local Storage

Game progress, preferences (theme, accent color, sound/haptics settings), and solve statistics are stored **strictly locally on your device** (using browser `localStorage` and Android `SharedPreferences`). You can clear this data at any time by resetting statistics inside the app or clearing the app's storage in Android Settings.

## Permissions & Network Access

- **Zero Android Permissions:** The Android application declares no `<uses-permission>` entries in `AndroidManifest.xml`—including no `INTERNET` permission.
- **Offline Runtime:** The Android app blocks all network loads (`blockNetworkLoads = true`) and loads all resources exclusively from its locally packaged bundle.
- **No Third-Party SDKs:** Pure Sudoku includes no advertising networks, analytics libraries, or external tracking scripts.

## Children's Privacy

Because Pure Sudoku collects no data of any kind, it is safe for users of all ages, including children under 13.

## Changes to This Policy

If this policy is ever updated, the revised version will be published in `PRIVACY.md` in the Pure Sudoku repository with an updated effective date.

## Contact

For questions about this privacy policy, open an issue at [github.com/trishul-developers/sudoku](https://github.com/trishul-developers/sudoku/issues).
