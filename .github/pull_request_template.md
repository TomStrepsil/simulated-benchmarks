## Issue

resolves #_ISSUE_ID_

## Details

<!-- Brief summary of PR purpose and code changes. -->

## Costs

<!-- When anything that decides a cost changes (`image/`, `src/simulation/`, the worker or the contract), say whether the costs the E2E run prints changed, and why. A change of image triggers a full rebuild for consumers, so it needs a minor release. Otherwise, say it doesn't apply. -->

## Scout rule

<!-- Any code cleaning performed (see https://biratkirat.medium.com/step-8-the-boy-scout-rule-robert-c-martin-uncle-bob-9ac839778385), unrelated to the issue (optional) -->

## Semantic Version Impact

<!-- Select ONE checkbox to indicate the semver impact of this change. Learn more at https://semver.org/. Leave all unchecked (or remove this section entirely) if neither the action (`action.yml`, `src/`, `page/`, `image/`, `images.json`) nor the npm package changes. -->

- [ ] **PATCH** - Bug fixes and minor changes (backwards compatible)
- [ ] **MINOR** - New features (backwards compatible), or a change of image
- [ ] **MAJOR** - Breaking changes (not backwards compatible), such as a new point schema

## Checklist

- [ ] PR starts with [_ISSUE_ID_], or `[NO ISSUE]`
- [ ] I have performed a self-review of my own code
- [ ] I have added tests that prove my fix is effective or that my feature works
- [ ] New and existing unit tests pass locally with my changes
- [ ] I have updated the guides in [`docs`](../docs), [`docs/points.md`](../docs/points.md) among them, where behaviour or records change, and kept [`README.md`](../README.md) to one page
