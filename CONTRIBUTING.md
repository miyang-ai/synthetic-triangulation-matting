# Contributing

Thank you for improving Synthetic Triangulation Matting (STM).

## Development

```bash
npm install
npm test
node src/cli.js --help
```

Changes to numerical thresholds, registration grids, or solver weights must include:

1. the reason for the change;
2. a synthetic or redistributable regression case;
3. before-and-after measurements from `npm run benchmark`;
4. an explanation of whether paper results in `arXiv:2612.02063` remain comparable.

Do not update golden values merely to make a dependency upgrade pass. First
identify the numerical behavior that changed.

## Data and privacy

Only contribute images that you have the right to redistribute. Do not submit
private user images, credentials, internal URLs, account identifiers, or
production traces.

By submitting a contribution, you represent that you have the right to license
it under this repository's applicable license.
