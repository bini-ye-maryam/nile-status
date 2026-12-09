# Nile Learn status

Checks every Nile Learn service about every five minutes from GitHub's computers
(`check.mjs`, run by `.github/workflows/check.yml`) and publishes the results:

- **Status page:** https://bini-ye-maryam.github.io/nile-status/
- **Alerts:** an outage opens an issue labelled `outage` that @mentions the
  owner, so GitHub emails them; the issue closes itself when the service is back.

`docs/status.json` holds the history the page reads (90 days per service).
