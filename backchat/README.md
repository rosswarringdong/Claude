# Backchat

An online party game for 3 to 8 birds (and up to 60 more in the crowd). Everyone gets a daft prompt, writes an answer, and the flock votes for the funnier one. Players join from any phone browser with a four-letter code, a link or a QR code. No app, no accounts.

## How a game goes

1. **Dawn Chorus.** Two prompts each, two birds per prompt. The flock splits 1,000 points by vote, with a 250 bonus if everyone picks you.
2. **Short and Tweet.** Same again for double points, but answers are three words at most.
3. **Night Owls.** One prompt for everybody. Each player scatters three seeds across their favourites for a share of 5,000.

Stuck? Send a pigeon: it brings back a random answer worth half points. Anyone can add home-made prompts in the lobby, and they get used in round one.

Any phone works on its own. To play in a room together, open the site on a telly or laptop and choose **Use this device as the big screen**. Over a video call, share that window.

## Put it online

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/rosswarringdong/claude/tree/claude/jolly-einstein-kx1182)

Settings are in `render.yaml` at the top of the repository. On Render's free plan the site sleeps after 15 quiet minutes and takes about a minute to wake, so open it before you send the link round. Games live in memory: a restart or redeploy ends any game in progress. Run one instance only.

## Run it yourself

    npm install
    npm start

It prints an address for your own computer and one for other phones on the same wifi. `npm test` checks the rules.

## Make it yours

- `prompts.js`: every prompt and pigeon answer, one per line
- `public/birds.js`: the bird drawings, as plain SVG shapes
- `public/style.css`: colours for each time of day are at the top
- `game.js`: rules, scoring and timings

Fonts are Dela Gothic One and Familjen Grotesk, both under the SIL Open Font License (see `public/fonts`).
