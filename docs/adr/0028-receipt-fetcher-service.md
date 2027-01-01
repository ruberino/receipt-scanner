# ADR-0028: An optional service fetches the receipts

- Status: Accepted
- Date: 2027-01-01

## Context

The receipts of Trumf and Oda are behind a login in the household's own accounts, with no API for third parties.
The household wants new receipts every week without approving anything, from inside the project: running only while the compose project runs, with nothing installed on the host.
ADR-0026 keeps logins and scraping out of the app.

## Decision

- `fetcher/` is its own image and compose service behind the `fetch` profile. The app is unchanged, and receives receipts through `POST /api/receipts/import` (ADR-0026).
- It is plain Node running TypeScript sources, with `sharp` as its one npm dependency. Chromium, Xvfb, openbox, x11vnc, websockify and noVNC come from Debian.
- A headful Chromium runs only during a fetch or a login, driven over `--remote-debugging-pipe`, so there is no debugging port. The profile is in a named volume and is closed cleanly, with `--restore-last-session`, so session cookies survive.
- Reading a shop is a script run in the shop's own page, with the owner's session. The service never sees a password.
- The schedule is in the process: a weekly day and time in Europe/Oslo, and a run at start when the last complete one is more than seven days old. A run is complete when both shops were read and the app took every receipt.
- A login is done by the owner in the service's browser, shown by noVNC on a page published on `127.0.0.1:6080` only. x11vnc and websockify run only while a login is needed, and listen inside the container.
- Any website the owner visits can send requests to localhost, and the view shows a logged-in shop session. So every request needs the `Host` of the page, every `POST` and WebSocket upgrade also its `Origin`, and the page refuses to be framed.
- A bot check stops that shop and is shown on the page. Nothing is done to avoid or get past one.
- A shop that answers `403` is shown as blocking, and one that answers `429` or `5xx` as failed; both are left alone for the rest of the run. Only `401` and being sent to the login page mean logged out.
- While a login is waited for, a shop is asked only after its tab has moved to a new address on the shop's site, or on `Hent nå`, at least 15 seconds apart and at most 20 times.
- A Trumf page without the receipt data looks the same logged out as changed, and the page says either. Transactions of no known kind, unreadable times and an unknown payment status on an older Oda order are errors, so the run is not complete.
- Recent Trumf transactions of an unknown chain or kind are counted per value on the page and in the log. Trumf has partners that are no grocery stores, so this is information and no error.
- The log holds counts, dates and error messages; no cookie, password, receipt content or page text.
- Chromium runs with `--no-sandbox`, because its sandbox needs user namespaces or a privilege the container does not have. This is acceptable here: the container runs as a non-root user, holds only the shop sessions and the app password, and the browser is sent to the two shops' sites and their login pages only.

## Consequences

- The image is large, since it carries a browser. Households that do not set the profile never build it.
- A fault in Chromium has one layer less between it and the container. The image must be rebuilt now and then to get Chromium's security updates.
- The scripts depend on how the shops' pages are built, and stop working when those change. The page then shows that the shop needs a login or failed.
- Other containers in the same compose network can reach port 6080 and send any `Host` and `Origin`. The checks are against web pages, not against those.
- A PC that is off for more than five weeks can miss Trumf receipts, since each fetch looks 35 days back.
- The login is a session in a volume; whoever controls Docker on the PC can use it.

## Alternatives considered

- A script on the host, run by the operating system's scheduler and the host's browser: rejected, as it installs things outside the project and runs when the project does not.
- Fetching in the app: rejected, as it would put a browser and store sessions in the image that is deployed (ADR-0026).
- Headless Chromium: rejected, as a login needs a window the owner can see.
- A scheduler container or cron: rejected, as one process with a timer is all that is needed.
- Enabling the Chromium sandbox with a seccomp profile or `SYS_ADMIN`: rejected, as that loosens the container itself.
