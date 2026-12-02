# Contributing

Thanks for helping. This page explains how to propose a change. To run the project locally, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Before you start

- **Bugs:** open an issue with the steps to reproduce, what you expected and what happened. For an import or export problem, attach a small `.docx` that shows it (with nothing private in it).
- **Bigger changes:** open an issue first to agree on the approach, especially for the editor's layout, `.docx` reading or writing, the database schema or the API's shape.

## Making a change

1. **Fork and branch.** Fork the repository, then create a branch from `main`: `git checkout -b fix/table-width-in-footer`.
2. **Make the change.** Follow the [conventions](docs/DEVELOPMENT.md#5-conventions): small focused edits, comments that say why, no reordering of OOXML, new migrations rather than edited ones.
3. **Add or update tests.**
   - **API behaviour:** an `*IntegrationTests` class in `backend/src/test`.
   - **Editor import/export:** a check in `verify/`.
4. **Run the checks locally:**
   ```bash
   npm run build && npm run verify
   cd backend && mvn test
   ```
5. **Update the docs** in `docs/` if you changed behaviour, an endpoint or a setting.
6. **Open a pull request.** Say what changed and why, and how you tested it. Include before/after screenshots for anything visible.

CI runs the same checks on your pull request. It must pass before review.

## Commit messages

Describe the change in the first line, in plain words ("Keep column widths when a footer table is resized"), with a short explanation below it if the reason isn't obvious.

## Security issues

Don't open a public issue for a security problem. Report it privately through GitHub's **Security → Report a vulnerability** on this repository.
