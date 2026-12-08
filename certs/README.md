# Russian Trusted Root CA bundle

The bundle was added for TLS verification of `iss.moex.com`. Exchange data was
removed from the site in 12.2026 (MOEX permits use of its information only through
a paid product), but the bundle stays: it is wired into `api/russia-insights.js`
and `api/russia-history.js` through `vercel.json` `includeFiles` and the Vercel
environment setting `NODE_EXTRA_CA_CERTS=certs/moex-ca-bundle.pem`, and the
remaining CBR requests from those functions may rely on it. The file name is kept
because that environment setting points to it; renaming is a separate step.

Certificate files were fetched directly from the official Ministry of Digital Development portal (`gu-st.ru`):

- Root CA PEM: https://gu-st.ru/content/lending/russian_trusted_root_ca_pem.crt
- Sub CA PEM: https://gu-st.ru/content/lending/russian_trusted_sub_ca_pem.crt

The root CA SHA-1 fingerprint was checked with OpenSSL and matches the published value:

`8F:F9:15:CC:AB:7B:C1:6F:8C:5C:80:99:D5:3E:0E:11:5B:3A:EC:2F`

`moex-ca-bundle.pem` concatenates the root certificate followed by the sub CA certificate. TLS certificate verification remains enabled.
