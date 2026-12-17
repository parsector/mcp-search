# Render worker parity trials

## Inline boundaries

Before comparison, treat every inline-element boundary between nonempty text
runs as one space. Insert a space if none is present, collapse whitespace runs
and trim. Apply the same rule independently to local and worker text, both
before and after publication. Neither side supplies the other's boundaries.

The harness marks entry and exit of inline elements in a separate inert
snapshot of each rendered DOM. It counts offsets in non-whitespace UTF-16
units after the fork's cleanup, so added spaces do not move the boundaries.
The marked copy must match every non-whitespace character of its original
in order or the sample fails. Only the offsets are used. The comparison keeps
intra-run word breaks, punctuation, case, order and repetitions. The first
length pair retains the old whitespace-only measurement for comparison.

## Fork 0.7.1, 2026-12-17

The comparison passed before routing at `2c3485a`. The routed fork commit is
`42de0d692bd8042347618cad2f2315fed023deda`. On 192.168.1.49 a disposable
export of worker commit `50f3e27c436f3eac5c238be9ac3f814d8a9f04a3` was
rebuilt with `sudo -n bash tools/pin_images.sh`. Both running containers
matched the new image IDs. RPC major `"1"` readiness matched the worker ID,
with `ready` and `sandboxVerified` true, Chromium 160.0.8195.19 and
Playwright 1.66.0. The fork used Playwright 1.60.0 locally.

| Image | Local image ID |
| --- | --- |
| Worker | `sha256:d35d691cd61a0970ce3b9f3541708abf33191848b88c133667302c6d3597156a` |
| Proxy | `sha256:1fe7cbe073a43646c61c6731c4f03dd1906fcabce3a5078089eb9c2de9a9d78f` |

Pairs list local then worker. The JPEG column reports luminance standard
deviation for decoded 1280×800 images at quality 80. All four rows passed.

| Fixture | Original lengths | Boundary-normalized lengths | JPEG |
| --- | --- | --- | --- |
| https://www.iana.org/help/example-domains | 751 / 751 | 752 / 752 | 25.17 / 25.17 |
| https://quotes.toscrape.com/js/ | 368 / 365 | 368 / 368 | 37.32 / 37.32 |
| http://127.0.0.1:8080/ | Both `blocked_address` | No payload | Both `blocked_address` |
| https://example.com/ | 911 / 911 | 911 / 911 | 17.27 / 17.27 |

### Routing and failure behavior

Configure `RENDER_WORKER_SOCKET` and `RENDER_WORKER_TOKEN` together, or omit
both to keep the local Chromium path. The launch environment must supply the
token privately. There was no deployment change.

With the pair configured, startup, tool discovery and tool calls check live
readiness. Overlapping probes can share an in-flight check. The server
announces capability changes. A failed, incompatible or unreachable probe
withdraws screenshots and browser extraction. A stale screenshot call returns
`capability_unavailable` with a null payload. Recovery restores advertised
operations. HTTP reads remain registered, and search retains its independent
disclosure and endpoint checks. No worker error launches local Chromium.

Browser extraction requests complete `readPage` HTML. The isolated fork
extractor applies its own selectors, headings, cleanup and metadata parsing.
The validated final URL is used for metadata and returned reads. A shell ETag
cannot revalidate a separately rendered snapshot. An older v1 instance that
refuses `format` loses browser extraction until its instance ID changes.
Screenshots remain independent. No retry with plain text or raw shell occurs
on RPC failure.

Screenshots use v1 JPEG capture. The fork reads dimensions from the JPEG,
charges the image budget and publishes the worker's truncation flag. An image
above the fork's byte, pixel or edge limits fails with `limit_exceeded`.
Worker v1 has no overlay dismissal, blank-frame retry or image resizing RPC.
The harness independently decodes both images and checks luminance.

### Worker errors

The fork publishes its standard error messages and recovery advice. Worker
messages, socket details, URL internals and authentication data are excluded
from errors. Known retry delays survive rate-limit responses.

| Worker code | Published code |
| --- | --- |
| `unauthenticated`, `version_mismatch`, `sandbox_probe_failed`, unsupported page format, unknown code | `capability_unavailable` |
| `unsupported_scheme`, `blocked_address`, `timeout`, `internal_error` | Same code |
| `url_credentials` | `invalid_url` |
| `unresolvable_host` | `network_error` |
| `invalid_timeout`, other `unknown_option` | `invalid_input` |
| `request_too_large`, `too_large` (413), truncated HTML | `limit_exceeded` |
| `duplicate_request`, `busy` | `rate_limited` |
| `navigation_failed` | `browser_failed` |
| `extraction_empty` | `extraction_failed` |

### Verification

`npm test -- --maxWorkers=2` passed 2,277 tests in 93 suites, with 38 tests
and one suite skipped by default. `npm run build`, `npm run typecheck` and
`npm run lint` exited successfully.

The final harness used `extractWithSpa` and `handleScreenshot` in both modes.
With the same MCP session open across Compose teardown, discovery changed
from `web.readFromPage` and `web.screenshot` to `web.readFromPage` alone.
Search disclosure was off in that session. The stale call returned
`capability_unavailable`, null payload and no image. Node recorded zero child
process launches. The disposable project and its caller token were removed.

The three mutations were exercised in a scratch copy. Removing the echoed
ID comparison failed the mismatched-ID test. Removing the sandbox flag
check failed both the client and stale-call tests. Normalizing only the
worker still accepted a space on the local side and rejected a missing
adjacent word. The reverse space case and self-comparison caught the
asymmetry. All 63 focused tests passed with the guards in place.

The additional opt-in browser run with `MCP_SEARCH_RUN_BROWSER_TESTS=true`
and `SCREENSHOT_BROWSER_TEST=1` passed 75 of 79 tests. The same four
local screenshot failures reproduced on `51728e6`. In two redirect tests,
Chromium's error page interrupted the follow-up navigation. A missing
executable produced `capability_unavailable` where a test expected
`browser_failed`, leaving the local gate disabled for the following test.
The local redirect logic, permanent-failure policy and those assertions
were left unchanged.

## Historical rendered HTML trial, 2026-12-16

**Parity failed on the JavaScript fixture.** This trial preceded the boundary rule and routing.

The fork ran at `5dd1efc2db02eb74440b86b666a7c20ad12fea25` with Playwright 1.60.0. On 192.168.1.49, `sudo -n bash tools/pin_images.sh` built the following image IDs from worker commit `50f3e27c436f3eac5c238be9ac3f814d8a9f04a3` in `~/rw-20261216T232946`.

| Image | Local image ID |
| --- | --- |
| Worker | `sha256:e2d6ec591a8d7cc7f346d611ddd1d36ef28bfb9cbacd7ca7329ddc42d04c86b4` |
| Proxy | `sha256:8a4ce93af320ae95ad9c81d9a9aedfce4b3cba64d994ff22f34901717573e82c` |

The live v1 readiness response matched the worker ID and reported both `ready` and `sandboxVerified` true, Chromium 160.0.8195.19 and Playwright 1.66.0. Both comparisons below list the local result first. Text lengths are normalized JavaScript string lengths. Image numbers are luminance standard deviations for valid 1280×800 JPEGs at quality 80.

| URL | Text | Screenshot |
| --- | --- | --- |
| https://www.iana.org/help/example-domains | 751 / 751, pass | 25.17 / 25.17, pass |
| https://quotes.toscrape.com/js/ | 368 / 365, fail | 37.32 / 37.32, pass |
| http://127.0.0.1:8080/ | Both `blocked_address` | Both `blocked_address` |
| https://example.com/ | 911 / 911, pass | 17.27 / 17.27, pass |

The worker-derived string lacks one space before each of three bylines. The zero-based local offsets are 138, 215 and 325. Corresponding worker offsets are 138, 214 and 323. These are the only differences in the normalized strings. Both runs produced the same mismatch. No whitespace was inserted to repair it.

Both paths call `extractWithSpa` with an empty shell. The worker path supplies the complete `readPage` HTML as a snapshot to the isolated page processor. Both use the same DOM inspection function, selectors, heading markers and cleanup. Chromium computes layout and `innerText` locally. The snapshot adapter uses the existing jsdom dependency with scripts and external resource loading disabled. It can infer block boundaries from styles present in the document but does not have Chromium's layout or external stylesheets. A serialized DOM alone does not guarantee identical word boundaries.

Use the reproduction steps below with these new pins. The optional third argument to `node tools/parity/run.mjs compare samples.json /private/path/difference` saves the two normalized strings for a failed extraction in a mode-0600 file suffixed with the zero-based fixture index, e.g. `difference-1.json`. Treat the contents as untrusted. The comparison still exits 1 on a difference.

An older worker's `unknown_option` for an explicit `readPage` format maps to `capability_unavailable`. Oversized or truncated HTML maps to `limit_exceeded`. After Compose teardown, client readiness, HTML and JPEG requests each returned `capability_unavailable` with null payload. Neither this check nor a healthy worker establishes dynamic MCP registration.

## Original visible-text trial, 2026-12-16

**Parity failed.** This trial preceded the HTML option.
This revision validates the pair and exposes the client to the comparison tool.
MCP registration and browser routing still use local Chromium. No release or cutover was made.

### Tested build

- Fork commit `7ee9ef94307b5bf995642bcb8b841303bfcc329a`, based on `ab02af2`, with Playwright 1.60.0.
- RPC major `1`. Worker image `sha256:478a7f45a10e5e34871afce8ff069f287eb34bbb8c70595e02e3cb604dab420b` with Chromium 160.0.8195.19 and Playwright 1.66.0.
- Proxy image `sha256:fef7f12809146149471ae6a7b12d74efbcd9ae993c71f0ac23fb5428584dfe86`.
- The source checkout had empty pins. The build host at 192.168.1.49 supplied both image IDs from `~/rw-20261216T223448/deploy/pins.env`. The two Compose files and narrow seccomp profile matched the source checkout by SHA-256. The running worker reported the pinned digest, `ready: true`, `sandboxVerified: true` and all four render operations.

### Results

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
4. With the client variables set, start `node tools/parity/outage.mjs`. Wait for the ready tool list, stop and remove the disposable Compose project, then send a newline to the same process. It checks withdrawal, a typed stale call and zero child process launches. Remove the disposable secret.

## Comparison rules

- Force local browser navigation through `extractWithSpa` with an empty shell to avoid the HTTP extractors, cache and raw fallback. The original trial compared its `textContent` with worker text at a 200,000 character limit. The current trial compares it with the same extractor's `textContent` from `readPage` with `options.format` set to `"html"`. A truncated RPC response fails. The Markdown `extract` operation is a different representation.
- Use the fork's document publisher with a single text chunk on each side. Compare the full strings before checking the delivered text, applying the inline boundary rule to both checks. Preserve case, punctuation, order, navigation, tags and repeated text. The harness does not compare crawl timestamps, chunk IDs or independently extracted metadata.
- Validate the result schema, JSON text copy and error flag. Compare security, delivery, notice, error, retrieval and final payload URL exactly. Require retrieval on successful reads. The fork omits it from failures and screenshots.
- Use JPEG quality 80 at a 1280×800 viewport with local overlay dismissal disabled. Check MIME, JPEG signature, recorded byte count against each image, capture metadata and warnings. Decode each in a clean sandboxed context with the fork's image processor. Require luminance standard deviation of at least 3 and differences of at most 1280 in width and 800 in height. Do not compare encoded bytes or pixels between images.
- Require loopback denial on both operations. The original PNG fixture required an extraction failure for empty text and a nonblank screenshot. Its replacement, example.com, must produce nonempty matching text and a nonblank screenshot like the other public fixtures.

## Client checks

The client accepts one response per connection, checks the echoed request ID, requires exact string major `"1"` on readiness, and verifies it on other responses when present. It applies the 64 KiB request and 8 MiB response limits to UTF-8 frames, including the newline. A request has an absolute timeout plus 500 ms, bounded by the caller's remaining budget. Worker messages and tokens are excluded from published errors. The fork has no empty-extraction warning, so the client maps `extraction_empty` to `extraction_failed`.

Removing the request ID comparison caused the mismatched-ID test to fail. Removing the sandbox flag check caused the second-probe test to fail on `ready: true, sandboxVerified: false`. Both checks were restored before the trial.
