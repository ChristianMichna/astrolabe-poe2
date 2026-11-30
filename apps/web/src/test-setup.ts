import { configure } from "@testing-library/react";

// The first render of a page imports and renders the whole app shell in jsdom. On a busy CI runner
// (Turborepo runs the packages' tests side by side) that has taken longer than Testing Library's
// default of one second for `findBy*`, which failed tests that were waiting for the right text.
configure({ asyncUtilTimeout: 5000 });
