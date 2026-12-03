import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Ohne `globals: true` räumt Testing Library das DOM nicht automatisch auf.
afterEach(() => cleanup());
