# GitHub App setup

The portfolio refresh uses a GitHub App as its automation identity. The App opens and updates the facts pull request while the repo setting "Allow GitHub Actions to create and approve pull requests" stays off.

## Create

1. Open <https://github.com/settings/apps/new>.
2. Name: `portfolio-refresh`.
3. Homepage URL: `https://github.com/kcpatt27/portfolio`.
4. Webhook: off.
5. Repository permissions:
   - Contents: Read and write
   - Issues: Read and write
   - Pull requests: Read and write
   - Metadata: Read-only
6. Organization and account permissions: none.
7. Create the App. Note the App ID.
8. Generate a private key and download the `.pem`.
9. Install the App. Choose "Only select repositories" and select `portfolio`.

The manifest in `docs/github-app-manifest.json` is the same setup if you prefer the manifest flow.

## Store the credentials

In `kcpatt27/portfolio` -> Settings -> Secrets and variables -> Actions:

- New repository variable: `APP_ID` = the App ID.
- New repository secret: `APP_PRIVATE_KEY` = the full contents of the `.pem`.

The workflow at `.github/workflows/refresh.yml` checks for both. If they are absent, it keeps the Phase 0 issue-only path. If they are present, it mints an installation token and opens or updates the facts PR.

## Security conditions

- Keep Settings -> Actions -> General -> "Allow GitHub Actions to create and approve pull requests" off. The App token is separate from `GITHUB_TOKEN`; turning the setting on would let any workflow approve its own PR.
- Install the App on `portfolio` only, not all repositories.
- The workflow mints a token with `owner: kcpatt27` and `repositories: portfolio`.
- Branch protection on `main`: require one human review and do not allow the App to bypass it. The App can open a PR; it cannot merge one.
- The App has no `administration`, `actions`, or `workflows` permission.
- Rotate the private key annually and on any suspicion. Uninstalling the App revokes every token.

## Test

1. Run `gh workflow run refresh.yml --repo kcpatt27/portfolio --ref main`.
2. With the App credentials set, the run should push `status/facts` and open or update a PR titled `chore: refresh project facts`.
3. If the PR step fails, the workflow opens or updates the issue `chore: portfolio facts refresh` with the compare URL, and the run stays red.
4. Without the credentials, the run uses the Phase 0 issue path.

## Why the App

A fine-grained PAT is simpler, but it acts as the owner, so the PR looks human-authored and cannot be distinguished from a manual one. The App has its own identity, per-permission scope, a one-hour installation token, and a separate audit trail. The tradeoff is the long-lived private key and the extra setup, which is why the fallback path stays available.
