# 🍽️ NutriSnap (merryshipmas)

Snap a photo of your food → AI estimates calories and nutrients → log what you eat each day → see whether your diet is balanced.

## Features
- 📷 Take or upload a food photo; Claude (via NutriSnap's backend) or your own provider estimates nutrition
- ⚖️ Adjust the portion, then add to today's log (breakfast / lunch / dinner / snack)
- 📊 Daily calorie progress plus macro and fiber progress bars
- 💯 Balance score with tips (macro ratio, fiber, calorie goal)
- 📅 Last 7 days calorie chart
- 🌐 Android app: switch between English and Traditional Chinese, and between light and dark mode, with the buttons in the top bar. The app follows your phone's language and theme until you pick one, then remembers your choice. The AI's estimate (dish name, ingredients, note) is shown as the AI returned it.
- 🔒 Meal logs and settings stay on your device; photos are sent to the selected AI provider

## Analyze a photo

[Open NutriSnap](https://nutrisnap.steventeng2022.workers.dev/), choose a photo, then select **Analyze photo**. Check the estimate and adjust the serving size before saving. **Try demo** uses sample data without sending a photo.

Select the AI source above the photo or open **Settings**.

- **NutriSnap (Claude)** is the default for new users. Both the website and the Android app send the photo to NutriSnap's Worker, which asks Claude. You do not need a key or a server address.
- **Custom provider** uses your own **Base URL, API key and Model ID**, and your own account quota. Choose the API format: *Anthropic Messages* (default, `https://api.anthropic.com`) or *OpenAI-compatible* (for example `https://api.openai.com/v1`; the app calls `<Base URL>/chat/completions`). The model must accept image input. The app sends the photo and key directly to that provider, never through NutriSnap's Worker, and a failed request never switches providers automatically. Base URLs must use https.

The browser stores the key in this tab's session storage. Switching back to NutriSnap and saving clears it. Android uses secure storage. To remove an Android key, select NutriSnap, tap **Forget saved API key**, then save. Meal history stays on the device.

## Cloudflare deployment

One Worker, `nutrisnap`, serves both the web app in `public/` and the API, `POST /api/analyze`, at https://nutrisnap.steventeng2022.workers.dev/. Browsers can only call the API from that site; Android sends no Origin. The Worker calls the Claude Messages API using the model in the `ANTHROPIC_MODEL` variable (default `claude-sonnet-5-5`). The API key is **never stored in the repository**: set it as a Worker secret. Until it is set, `/api/analyze` returns 503 and the apps' custom-provider option still works.

```sh
node --test tests/analysis.test.mjs
npx wrangler login
npx wrangler deploy
npx wrangler secret put ANTHROPIC_API_KEY
```

You can also add the secret in the Cloudflare dashboard: Workers & Pages → `nutrisnap` → Settings → Variables and Secrets → Add → type *Secret*, name `ANTHROPIC_API_KEY`. Secrets survive later deployments. For development, put `ANTHROPIC_API_KEY=...` in an untracked `.dev.vars` file and run `npx wrangler dev`. The public endpoint accepts `POST /api/analyze` with a JSON body containing an `image` field (base64 JPEG, PNG or WebP, up to 5,000,000 base64 characters). The rate limit is approximately 12 analyses per minute per client IP at each Cloudflare location.

## Android APK

Download the APK from [GitHub Releases](https://github.com/lin3598197/NutriSnap/releases/latest). Release APKs share a signing certificate and the package name `com.nutrisnap.nutrisnap`. Install a newer Release APK over an earlier Release APK to keep your meals and settings.

If you have an APK from the old GitHub Actions artifacts, save your meal history before switching to Releases. The old debug builds used a different certificate.

1. Enable USB debugging and connect the Android device while the old APK is still installed. On Windows, with Android Platform Tools on your PATH, run `powershell -File scripts/export-legacy-meals.ps1` from the repository. The script exports only meal history to `NutriSnap-meals.json`. If you have multiple devices, pass `-Serial` with the device from `adb devices`.
2. Confirm the backup file exists and copy it to a folder on your phone such as Downloads. Keep a copy outside the app.
3. Uninstall the old debug app, install the Release APK, and select **Import meal backup** below the meal list to restore the file.

Maintainers create a Release by pushing a tag such as `v1.3.0` for a commit on `main`. Set `version` in `flutter_app/pubspec.yaml` to match the tag and use `major × 1,000,000 + minor × 1,000 + patch` as the build number. The workflow tests, signs and verifies the APK before publishing. It uses the existing `ANDROID_SIGNING_KEYSTORE` and `ANDROID_SIGNING_PASSWORD` Actions secrets. Keep a secure backup of the original keystore and its password for future builds.

Run `flutter pub get` and `flutter test` in `flutter_app/` to test the app. For a self-hosted Worker, supply `--dart-define=NUTRISNAP_WORKER_URL=https://your-worker.example.com` at build time. The default build uses the original `nutrisnap-backend.lin3598197.workers.dev` Worker.

Nutrition values are estimates.
