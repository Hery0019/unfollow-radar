# Unfollow Radar

See who doesn't follow you back on GitHub, who followed you and then unfollowed, and clean up your following list safely.

**Everything runs in your browser.** There is no server: the page talks only to `api.github.com`, and your token never leaves your tab.

## Features

- **Not following back**: accounts you follow that don't follow you.
- **Unfollowed you**: accounts that followed you and then left (follow-for-follow, then unfollow), with dates.
- **Fans**: accounts that follow you and that you don't follow back.
- **Bulk unfollow**, done safely: you pick who, you confirm, and requests go out one by one with a delay. You can stop at any time.
- **Keep list (★)**: star accounts you always want to follow (maintainers, orgs, friends). They can never be selected for unfollowing.
- Works for any public account without a token; a token is only needed to unfollow.

## Use it

1. Open the site and type your GitHub username. That's enough to see the lists.
2. To unfollow from the page, create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new):
   - **Account permissions → Followers → Read and write**. Nothing else, no repository access.
   - A short expiration (7 days) is plenty.
3. Paste it in the *Token* field, click **Analyze**, select accounts, then **Unfollow selected**.

The token is stored in `sessionStorage` (gone when you close the tab). Your keep list and browser history are stored in `localStorage` on your device only.

## How "Unfollowed you" works

GitHub doesn't keep a history of unfollows, so the app compares snapshots of your followers:

- **In the browser**: each time you click *Analyze*, a snapshot is saved locally and compared with the previous one. You only see changes between your visits, on that browser.
- **Daily history (optional)**: let a GitHub Action take a snapshot every day. See below.

## Daily history (optional)

1. Click **Use this template** at the top of this repo to create your own copy.
2. In your copy, go to **Actions** and enable workflows, then run **Daily follower snapshot** once by hand.
3. Go to **Settings → Pages**, set **Source: Deploy from a branch**, branch `main`, folder `/ (root)`.
4. Open `https://<your-username>.github.io/<repo-name>/` and analyze your username.

Every day the Action saves `data/history.json` in your repo, and your page shows the full timeline of who followed and unfollowed you.

- It uses the built-in `GITHUB_TOKEN` and only **reads** public follower lists. It never follows or unfollows anyone.
- It tracks the repository owner. To track another account, add a repository variable `GH_USER` (**Settings → Secrets and variables → Actions → Variables**).
- Follower lists are public on GitHub anyway, but `data/history.json` is visible to anyone if your repo is public. Make your copy private if you prefer, and run the page locally.

## Run locally

It's plain HTML, CSS and JavaScript with no build step:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Play fair

Mass following and unfollowing can be considered inauthentic activity under [GitHub's Acceptable Use Policies](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies). This tool is built to stay on the right side of them: no automatic unfollowing, a manual selection and confirmation every time, and a delay between requests. Please don't fork it into a follow/unfollow bot.

## License

[MIT](LICENSE)
