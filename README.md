# Job Scan

Web app for install jobs: scan serial numbers by category, take the job photos, then copy one organised message into Slack.

- Installs on Android and iPhone from the browser, and opens without signal once installed.
- Jobs and photos are saved only on the phone that made them. Nothing is uploaded.
- Plain HTML, CSS and JavaScript. No build step.

## Publish on GitHub Pages

1. Push these files to the `main` branch of a repository.
2. In the repository: Settings > Pages > Deploy from a branch > `main` / root.
3. Open the `https://` address on the phone. The camera only works over https.

## Install on the phone

- Android (Chrome): menu > Add to Home screen > Install.
- iPhone (Safari): Share > Add to Home Screen.

## Release an update

Raise the number in `CACHE` in `sw.js`, then push to `main`. Phones update when the app is opened with a connection.

## Change the categories or Slack headings

Edit `CATEGORIES` in `message.js`.

## Bundled libraries (`vendor/`)

- zxing-wasm 3.1.9 (MIT): reads codes on phones without a built-in reader.
- Atkinson Hyperlegible Next (SIL OFL 1.1): keeps 0/O and 8/B easy to tell apart.
