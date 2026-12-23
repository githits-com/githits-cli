# Testing Guide

This document provides comprehensive testing patterns for githits-cli.

## Quick Reference

- **Test Runner**: Bun test (`bun test`)
- **Mocking**: Bun's built-in `mock()` function
- **Tool Testing**: See tool test files alongside implementations (e.g., `packages/mcp/src/tools/search.test.ts`)

## Testing Philosophy

- **Test behavior, not implementation**: Focus on inputs and outputs
- **Use dependency injection**: Mock services at the interface level
- **Enable isolation**: Each test should be independent
- **Keep tests fast**: Mock external calls, avoid network

## Test Structure

### Basic Pattern

```typescript
import { describe, expect, it, mock } from "bun:test";
import { createMyTool } from "./my-tool.js";
import { createMockGitHitsService } from "../services/test-helpers.js";

describe("createMyTool", () => {
  it("returns tool with correct metadata", () => {
    const tool = createMyTool(createMockGitHitsService());
    expect(tool.name).toBe("my_tool");
    expect(tool.description).toContain("expected text");
  });

  it("calls service with correct arguments", async () => {
    const search = mock(() => Promise.resolve("# Result"));
    const mockService = createMockGitHitsService({ search });
    const tool = createMyTool(mockService);

    await tool.handler({ query: "express middleware" }, {});

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ query: "express middleware" })
    );
  });
});
```

### Mock Service Pattern

Create a central mock factory in `test-helpers.ts`:

```typescript
import { mock } from "bun:test";
import type { GitHitsService } from "@githits/core-internal";

export function createMockGitHitsService(
  impl: Partial<GitHitsService> = {}
): GitHitsService {
  return {
    search: mock(() => Promise.resolve("# Example\n```js\nconsole.log('hi')\n```")),
    ...impl, // Override specific methods
  };
}
```

### Test Categories

#### 1. Metadata Tests

Verify tool configuration is correct:

```typescript
it("returns tool with correct metadata", () => {
  const tool = createSearchTool(createMockGitHitsService());
  expect(tool.name).toBe("search");
  expect(tool.description).toContain("code examples");
});
```

#### 2. Service Call Tests

Verify services are called with correct arguments:

```typescript
it("calls service with search params", async () => {
  const search = mock(() => Promise.resolve("# Result"));
  const mockService = createMockGitHitsService({ search });
  const tool = createSearchTool(mockService);

  await tool.handler({ query: "express middleware", language: "javascript" }, {});

  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ query: "express middleware", language: "javascript" })
  );
});
```

#### 3. Success Path Tests

Verify correct output when service returns data:

```typescript
it("returns search results as text", async () => {
  const mockService = createMockGitHitsService({
    search: mock(() => Promise.resolve("# Express middleware example\n```js\napp.use(...)\n```")),
  });

  const tool = createSearchTool(mockService);
  const result = await tool.handler({ query: "express middleware", language: "javascript" }, {});

  expect(result.isError).toBeUndefined();
  expect(result.content[0]?.text).toContain("Express middleware");
});
```

#### 4. Error Path Tests

Verify error handling:

```typescript
it("returns error when service throws", async () => {
  const mockService = createMockGitHitsService({
    search: mock(() => Promise.reject(new Error("Network error"))),
  });

  const tool = createSearchTool(mockService);
  const result = await tool.handler({ query: "test", language: "javascript" }, {});

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("Network error");
});
```

## Best Practices

### 1. Use Mock Factory

Always use `createMockGitHitsService()` instead of manually creating mocks:

```typescript
// Good: Use factory
const mockService = createMockGitHitsService({ search: myMock });

// Bad: Manual mock object
const mockService = { search: myMock };
```

### 2. Test One Thing Per Test

```typescript
// Good: Single assertion focus
it("passes language parameter to service", async () => {
  const search = mock(() => Promise.resolve("result"));
  // ...
  expect(search).toHaveBeenCalledWith(
    expect.objectContaining({ language: "javascript" })
  );
});

// Bad: Multiple unrelated assertions
it("works correctly", async () => {
  // tests name, description, service call, and output format
});
```

### 3. Use Descriptive Test Names

```typescript
// Good: Describes behavior
it("calls service with language from user input", ...);
it("returns error when API token is missing", ...);

// Bad: Vague names
it("works", ...);
it("handles error", ...);
```

### 4. Handle Optional Results Safely

```typescript
// Good: Safe access with fallback
expect(result.content[0]?.text).toContain("expected");

// Bad: Assumes array has elements
expect(result.content[0].text).toContain("expected");
```

### 5. Match Simulated Platform Paths

When a test changes `process.platform`, environment variables, or fixtures to simulate another OS, the file-system mock must use that OS's path semantics too.

```typescript
import { win32 } from "node:path";

const fs = createMockFileSystemService({
  getHomeDir: mock(() => "C:\\Users\\test"),
  joinPath: mock((...segments: string[]) => win32.join(...segments)),
});

expect(configPath).toBe(
  win32.join("C:\\Users\\test", "AppData", "Roaming", "githits"),
);
```

Do not assert mixed path strings such as `C:\\Users\\test/AppData/Roaming/githits`. Those fixtures are neither real POSIX nor real Windows paths, and they can hide Windows-only bugs. Prefer computed expectations via `node:path` (`win32` for Windows, default `join` or POSIX-style mocks for POSIX-only tests).

### 6. Spy on `process.exit` When a Command Can Exit

CLI command actions call `process.exit(1)` on errors. A test that expects an exit must spy on `process.exit` and make the spy throw a sentinel it catches, as the parity helpers do. The test preload (`test/preload.ts`, set in `bunfig.toml`) replaces `process.exit` with a function that throws, so an unexpected exit fails that test instead of ending the `bun test` run without a summary. Services report a throwing `fetch` or service mock as a request failure, so an assertion inside a mock surfaces only as the command's error text: record the request and assert after the command returns, or keep the first mock failure and rethrow it from the exit spy.

## Running Tests

CLI and MCP smoke suites use disposable homes. Scoped live probes default to
file auth storage and preserve an explicit `GITHITS_AUTH_STORAGE` override;
host file credentials are not copied. Supply existing credentials through the
child environment when authenticated coverage is required, without printing or
persisting them. With no credentials, the suites must validate `AUTH_REQUIRED`
and skip their live cohorts.

```bash
# Run all tests
bun test

# Run specific test file
bun test packages/mcp/src/tools/search.test.ts

# Run tests matching pattern
bun test --grep "search"

# Run with watch mode
bun test --watch
```

## Test File Organization

```
packages/mcp/src/
  tools/
    search.ts              # Implementation
    search.test.ts         # Tests
  services/
    test-helpers.ts        # Shared mock factories
src/
  commands/
    login.ts               # Implementation
    login.test.ts          # Tests
  services/
    githits-service.ts     # Implementation
    githits-service.test.ts # Tests
    test-helpers.ts        # Service mock factories
```

Keep test files next to implementations for easy navigation.

## Coverage Goals

- All public functions should have tests
- Error paths should be tested
- Edge cases should be covered
- Pure functions should have thorough unit tests
