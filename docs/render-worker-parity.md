# Render worker parity trial, 2026-12-16

**Parity failed.** Keep both worker variables unset when launching the MCP server.
This revision validates the pair and exposes the client to the comparison tool.
MCP registration and browser routing still use local Chromium. No release or cutover was made.

## Tested build

- Fork commit `7ee9ef94307b5bf995642bcb8b841303bfcc329a`, based on `ab02af2`, with Playwright 1.60.0.
- RPC major `1`. Worker image `sha256:478a7f45a10e5e34871afce8ff069f287eb34bbb8c70595e02e3cb604dab420b` with Chromium 160.0.8195.19 and Playwright 1.66.0.
- Proxy image `sha256:fef7f12809146149471ae6a7b12d74efbcd9ae993c71f0ac23fb5428584dfe86`.
- The source checkout had empty pins. The build host at 192.168.1.49 supplied both image IDs from `~/rw-20261216T223448/deploy/pins.env`. The two Compose files and narrow seccomp profile matched the source checkout by SHA-256. The running worker reported the pinned digest, `ready: true`, `sandboxVerified: true` and all four render operations.

## Results

Lengths are normalized JavaScript string lengths. Each pair lists local first.

| URL | Text | Screenshot |
| --- | --- | --- |
| https://www.iana.org/help/example-domains | Failed, 751 vs 1,246. The worker included site navigation before “Example Domains” at offset 0. | Both JPEG 1280×800, luminance standard deviation 25.17 each |
| https://quotes.toscrape.com/js/ | Failed, 368 vs 1,495. At offset 158 the worker retained tags and additional quote text missing locally. | Both JPEG 1280×800, luminance standard deviation 37.32 each |
| http://127.0.0.1:8080/ | Both `blocked_address` | Both `blocked_address` |
| https://www.w3.org/Icons/w3c_home.png | Both `browser_failed`. The expected empty extraction was not demonstrated. | Both `browser_failed`. No images to compare. |

The compared envelope fields matched for each operation. Successful text results contained document retrieval.
The PNG URL redirected and neither browser produced a usable image. Matching failures do not prove non-HTML support.
The preliminary run used CERN's first website, which failed TLS certificate validation. IANA replaced it before the measured run. The separate local comparison container needed the project's outbound network for public HTTP access.

The local SPA extractor removes navigation and other elements, then applies `cleanRenderedCssFromText`.
The worker's `readPage` returns visible text. Neither navigation nor missing quotes are whitespace.
Agreement on which text to return is needed before routing. No text was removed to reconcile the samples.

## Reproducing the comparison

1. Build the fork with `npm run build:js`. Start an isolated worker Compose project with the pinned images, `deploy/compose.yaml` and `tests/compose.probe.yaml`. Give the worker a fresh uid-1000 mode-0700 socket directory in scratch and a disposable caller token. Use the host bind source corresponding to the caller's mounted scratch directory. The caller needs only the Unix socket.
2. In a separate client process, set `RENDER_WORKER_SOCKET` to the mounted `worker.sock` path and `RENDER_WORKER_TOKEN` to the caller's token. Run `node tools/parity/run.mjs worker /path/to/new-samples.json`. The output contains untrusted page data and images. Use a private, previously unused filename.
3. On a host with a verified Chromium sandbox, run `node tools/parity/run.mjs compare /path/to/new-samples.json` with both worker variables **unset**. This trial used a separate unprivileged container on the build host with the narrow sandbox profile, the fork's browser and modules mounted read-only, and the sample file mounted read-only. The ordinary local sandbox probe must succeed. The command exits nonzero on any failed row.
4. Stop and remove the disposable Compose project and remove the temporary secret. With the project stopped, both client readiness and screenshot calls mapped to `capability_unavailable` with null payload. This checks client errors only. MCP tool withdrawal has not been implemented.

## Comparison rules

- Force local browser navigation through `extractWithSpa` with an empty shell to avoid the HTTP extractors, cache and raw fallback. Compare its visible `textContent` with `readPage` at a 200,000 character limit. A truncated RPC response fails. The Markdown `extract` operation is a different representation.
- Use the fork's document publisher with a single text chunk on each side. Compare the full strings before checking the delivered text. Replace each run of whitespace with one space and trim the ends. Preserve case, punctuation, order, navigation, tags and repeated text. The harness does not compare crawl timestamps, chunk IDs or independently extracted metadata.
- Validate the result schema, JSON text copy and error flag. Compare security, delivery, notice, error, retrieval and final payload URL exactly. Require retrieval on successful reads. The fork omits it from failures and screenshots.
- Use JPEG quality 80 at a 1280×800 viewport with local overlay dismissal disabled. Check MIME, JPEG signature, recorded byte count against each image, capture metadata and warnings. Decode each in a clean sandboxed context with the fork's image processor. Require luminance standard deviation of at least 3 and differences of at most 1280 in width and 800 in height. Do not compare encoded bytes or pixels between images.
- Require loopback denial on both operations. For the PNG require an extraction failure for empty text and a nonblank screenshot. Neither expectation was relaxed.

## Client checks

The client accepts one response per connection, checks the echoed request ID, requires exact string major `"1"` on readiness, and verifies it on other responses when present. It applies the 64 KiB request and 8 MiB response limits to UTF-8 frames, including the newline. A request has an absolute timeout plus 500 ms, bounded by the caller's remaining budget. Worker messages and tokens are excluded from published errors. The fork has no empty-extraction warning, so the client maps `extraction_empty` to `extraction_failed`.

Removing the request ID comparison caused the mismatched-ID test to fail. Removing the sandbox flag check caused the second-probe test to fail on `ready: true, sandboxVerified: false`. Both checks were restored before the trial.
