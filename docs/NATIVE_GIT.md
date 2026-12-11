# Native Git

**Status: proposal.** Nothing here is built yet.

Workforce hosts Git repositories and pull requests itself, as part of each deployment, so a flow can work on code without GitHub or another host. Two native resources, a Git repository and a Git pull request, play the same part in flows as the GitHub ones (`github-repo-resource`, `github-pull-request-resource`): a push or a pull request triggers a task, and a task writes a file, opens a pull request or comments on one.

## Decisions

Made on 2026-12-10:

1. Hosting wraps Git's own server, `git http-backend`, behind Workforce's authentication. Workforce doesn't implement the Git protocol.
2. Pull requests start with: open, comment, review comments on a line, approve or request changes, merge (a merge commit) or close. Later: squash and rebase merges, protected branches, required reviews, status checks, forks.
3. Repositories belong to an organization, like workers and credentials. Flow resources name them.

## Pieces

| Piece | Where | Role |
|---|---|---|
| Repository record | `git_repositories` (core) | The organization, a name unique in it (`[A-Za-z0-9._-]`, as in a URL path), a description and the default branch. |
| Repository data | `<GitRepositoriesPath>/<orgId>/<repositoryId>.git` | A bare repository, on a volume that only the Git component uses: a Docker volume, a Kubernetes persistent volume, or `~/.workforce/personal/git` for the personal engine. Named by id, so renaming a repository moves nothing. |
| Git component | `workforce-server`, component `workforce-git-api` (included in `all`) | Serves Git over HTTP, the repository and pull request API, and Git reads for other processes. It is the only process that touches repository data, so it runs as one instance. |
| Smart HTTP | `/git/<orgId>/<name>.git/...` on the Git component | `info/refs`, `git-upload-pack` and `git-receive-pack`, passed to `git http-backend` once the caller is authenticated and allowed. |
| Repository API | `/orgs/:orgId/git-repositories` (core router, on the Git component) | Create, list, read, update and delete repositories; branches, commits, trees, files and diffs. |
| Pull request API | `/orgs/:orgId/git-repositories/:id/pull-requests` (same) | Pull requests, their diffs, comments and reviews, and merging and closing. |
| Pull request records | `git_pull_requests`, `git_pull_request_comments`, `git_pull_request_reviews` (core) | A pull request: number (per repository), source and target branch, title, body, author, status (`open`, `merged`, `closed`), and the merge commit. Comments are general or on a file and line of a commit. Reviews approve or request changes. |
| Git events | `git.push`, `git.pull_request` subjects | Branch updates, and pull request activity (opened, updated, commented, reviewed, a required check failed, merged, closed). |
| Git reads | `git.request` / `git.response` subjects | Other processes (the engine's resources) read files and diffs through the Git component, as session calls reach the engine. |
| Native resources | `git-repo-resource`, `git-pull-request-resource` (`objects/resource/impl`) | The GitHub resources' counterparts. |
| Excelsior | Repositories section | Repositories with their clone URLs, a file browser, commits and branches, pull requests with their diff, comments and reviews. |
| Clients | `workforce-api-client` `GitRepositoryAPI`, `PullRequestAPI` | As for every other API. |

## Contract

1. **Hosting.** The Git component runs `git http-backend` with `GIT_PROJECT_ROOT` set to the repository's own directory and `GIT_HTTP_EXPORT_ALL`, passing it the request and streaming its response. The server image adds `git` (2.38 or later, for `merge-tree --write-tree`). A push larger than `GitMaxPushBytes` (1 GiB by default) is refused. There's no Git LFS.
2. **Authentication.** Git clients send HTTP Basic credentials; the password is one of:
   - a **machine's device token**. The machine acts as its owner. `workforce-agent repo add <Workforce clone URL>` sets `workforce-agent credential` as that checkout's Git credential helper, so the token never goes into a remote URL or a Git config file.
   - a **personal access token**, created in Excelsior for one organization, with an expiry, stored only as a digest (`user_access_tokens`). It's for Git clients other than the agent.

   Each request checks the token's owner's organization roles, as `AuthorizationHelper` does for the API.
3. **Access.** Any member of the organization can clone, fetch and read. Developers, maintainers and admins can push, open and comment on pull requests, review and merge. Admins can create, rename and delete repositories. A repository in another organization returns 404.
4. **Pushes.** The Git component handles one push to a repository at a time. It records the branch tips before and after `git-receive-pack` and publishes the changed branches, with old and new commits, on `git.push`, together with the user who pushed. No hook scripts run in repositories. In the first version any developer can force-push or delete any branch except the default branch, whose deletion is refused.
5. **Pull requests.**
   - Opening one names a source and a target branch in the same repository.
   - The diff is `git diff <target>...<source>`. It's computed when asked for, not stored.
   - A push to the source branch marks the pull request updated and publishes it.
   - A line comment records the commit it was made on, so it stays attached to that version of the line.
   - Merging runs `git merge-tree --write-tree` for the tree, then `git commit-tree` with both parents, then moves the target branch only if it hasn't moved since (`git update-ref <branch> <new> <old>`). A conflict refuses the merge and lists the conflicting files. A merge, close or reopen publishes the pull request.
6. **Native resources.** Both name a repository of the organization, and run wherever the engine does: they read and write through the Git component with `git.request` / `git.response`.
   - `git-repo-resource`: settings `repository`, `branch` (the repository's default when missing) and `path_template` (`{{filename}}` matches one file name). A push to the branch that changes a matching file is a version of that file, which can trigger a task. Writing commits the file to the branch, without a working tree, and publishes the push.
   - `git-pull-request-resource`: settings `repository`, and `activity`: `all` (the default) or `feedback`, for only comments, reviews and failed required checks. Opening, reopening, updating, commenting on or reviewing a pull request is a version, unless this resource did it, and so is a [required check](NATIVE_CI.md) failing on it; the object is the pull request as a worker reads it (description, required checks and the output of failed ones, reviews, comments, diff). Writing opens a pull request (into the default branch unless named), or comments on one, as the GitHub resource does.
   - Writes act as the task's worker: pull requests, comments and reviews have a person or a worker as author (`authorId` or `authorWorkerId`), and commits carry the worker's name.
7. **The coding tool.** A flow's coding tool can name a Workforce repository. A machine adds it with `workforce-agent repo add <clone URL>` and pushes to it with `commit_and_push`. The clone URL normalizes like any other (`workforce.example/workforce-api/git/<orgId>/<name>`), so [machine repositories](CODING_TOOL.md#repositories) need no local-path naming. A pull request resource on the same repository then picks up what the task pushed.
8. **Personal engine.** Repositories live in `~/.workforce/personal/git`. The development flow's checkout gets the engine's repository as its origin, replacing its local-path origin.

## Steps

Each step is one commit, reviewed before the next.

1. **Repositories and hosting.**
   - The `git_repositories` table and its API.
   - The Git component with smart HTTP, `user_access_tokens`, and machine credentials through `workforce-agent credential`.
   - Push events.
   - `git` in the server image and a volume in the Docker deployment, plus the personal engine's path. The Kubernetes deployment needs persistent volume support in its app module and a `workforce-git-api` app; that follows separately.
   - Excelsior's repository list with clone URLs and access tokens.
2. **Browsing.** Commits, trees and files in the API, and Excelsior's file browser. (Branches and diffs came with pull requests.)
3. **Pull requests.** The pull request tables, API and events, the branch list and pull request diffs, and Excelsior's pull request list and page. Merges and pushes to a repository take turns, so a merge never races a push.
4. **Native resources.** (Done.) The two resources over Git reads and events, with their icons and palette entries in workforce-ui.
5. **Personal engine.** Its development repository moves into the engine.

The coding tool's steps continue after step 1 here: its worktrees and functions push to a Workforce repository as well as to any other. Steps 2–5 here can follow in parallel.

## Known limits

- One Git component per deployment, because repository data is on its volume. Several would need shared storage.
- No Git LFS, no SSH access, no forks.
- No mirroring from GitHub or other hosts yet. An existing repository is imported by pushing it to a new, empty Workforce repository.
