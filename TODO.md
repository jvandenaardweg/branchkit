# TODO

Personal running todo list for this project — manual actions (things only you can do,
outside the code) and project tasks still to be done. Check items off as you go; delete
them once truly done.

## Ship the first public release (in-app updater + release pipeline)

The release pipeline and in-app update system are implemented and merged. Before the first
signed release can go out, these **manual** steps are required:

- [ ] Enroll in the Apple Developer Program, create a **Developer ID Application**
      certificate, export it as `.p12`, base64-encode it, and add repo secrets
      `CSC_LINK` (the base64) + `CSC_KEY_PASSWORD` (the `.p12` password).
- [ ] Create an app-specific password for your Apple ID and add repo secrets `APPLE_ID`,
      `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` (notarization).
- [ ] Make the repository **public** (GitHub Releases is the update feed).
- [ ] Repo setting → **Allow GitHub Actions to create and approve pull requests**
      (release-please needs it).
- [ ] Start using **Conventional Commits** on `main` (`feat:` / `fix:` / `feat!:`) —
      release-please derives the version and changelog from them.
- [ ] Merge the first **release-please** PR to cut the first release (`v0.2.0`), then
      verify the signed `.dmg`/`.zip` attach and notarization passes
      (`spctl -a -vv` on the downloaded app).
- [ ] End-to-end check: install `v0.2.0`, ship a `v0.2.1`, confirm the in-app banner
      appears with the right notes and the update installs on restart.

## Deploy the www landing page (Cloudflare Workers)

The `apps/www` landing page scaffold and its deploy workflow
(`.github/workflows/deploy-www.yml`) are in place. Before the first deploy can run, these
**manual** steps are required:

- [ ] Create a Cloudflare API token (dashboard → My Profile → API Tokens → **Edit
      Cloudflare Workers** template) and add it as repo secret `CLOUDFLARE_API_TOKEN`.
- [ ] Add repo secret `CLOUDFLARE_ACCOUNT_ID` (dashboard → Workers & Pages → Account ID).
- [ ] Trigger the first deploy — merge to `main` (touching `apps/www/**`) or run the
      **Deploy www** workflow manually (`workflow_dispatch`) — and confirm the
      `pg-worktrees-www` worker comes up on its `*.workers.dev` URL.
- [ ] (Optional) Attach a custom domain to the `pg-worktrees-www` worker in the Cloudflare
      dashboard.

## Other

<!-- Add manual actions or project tasks here. -->
