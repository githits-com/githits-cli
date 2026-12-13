import { describe, expect, it, mock } from "bun:test";
import { AuthenticationError } from "@githits/core-internal";
import {
  DEFAULT_ACCOUNTS_URL,
  getAccountsUrl,
  SettingsServiceImpl,
} from "./settings-service.js";
import { createMockTokenProvider } from "./test-helpers.js";

const SETTINGS = {
  user_id: "0198a7d0-6750-7ace-a68c-418062117d95",
  default_language_id: null,
  license_mode: "safe" as const,
  blocked_license_ids: [],
  marketing_email_opted_out: false,
  example_generation_limit: null,
  terms_required: true,
};

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SettingsServiceImpl", () => {
  it("gets canonical settings with the active bearer token", async () => {
    const fetchFn = mock(() => Promise.resolve(response(SETTINGS)));
    const service = new SettingsServiceImpl(
      "https://accounts.githits.com",
      createMockTokenProvider({
        getToken: mock(() => Promise.resolve("ghi-static")),
      }),
      fetchFn as unknown as typeof fetch,
    );

    expect(await service.getSettings()).toEqual(SETTINGS);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://accounts.githits.com/functions/v1/settings/me");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({
      Accept: "application/json",
      Authorization: "Bearer ghi-static",
    });
  });

  it("sends only supplied fields in a PATCH", async () => {
    const fetchFn = mock(() => Promise.resolve(response(SETTINGS)));
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      fetchFn as unknown as typeof fetch,
    );

    await service.updateSettings({
      blocked_license_ids: [],
      marketing_email_opted_out: false,
    });

    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("PATCH");
    expect(init.redirect).toBe("manual");
    expect(JSON.parse(init.body as string)).toEqual({
      blocked_license_ids: [],
      marketing_email_opted_out: false,
    });
  });

  it("reports an Accounts redirect as a failed write", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(
        new Response(null, {
          status: 307,
          headers: { Location: "/redirected" },
        }),
      ),
    );
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      fetchFn as unknown as typeof fetch,
    );

    await expect(service.acceptTerms()).rejects.toThrow(
      "Account settings request failed with status 307.",
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("posts an empty object to the terms acceptance route", async () => {
    const fetchFn = mock(() =>
      Promise.resolve(response({ ...SETTINGS, terms_required: false })),
    );
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      fetchFn as unknown as typeof fetch,
    );

    await service.acceptTerms();

    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toEndWith("/functions/v1/settings/me/terms/accept");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
  });

  it("fails closed on malformed settings responses", async () => {
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      mock(() =>
        Promise.resolve(response({ ...SETTINGS, terms_required: "no" })),
      ) as unknown as typeof fetch,
    );

    await expect(service.getSettings()).rejects.toThrow(
      "invalid settings response",
    );
  });

  it("ignores additive settings fields from newer account APIs", async () => {
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      mock(() =>
        Promise.resolve(response({ ...SETTINGS, future_setting: true })),
      ) as unknown as typeof fetch,
    );

    await expect(service.getSettings()).resolves.toEqual(SETTINGS);
  });

  it("throws AuthenticationError when no active token exists", async () => {
    const fetchFn = mock(() => Promise.resolve(response(SETTINGS)));
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider({
        getToken: mock(() => Promise.resolve(undefined)),
      }),
      fetchFn as unknown as typeof fetch,
    );

    await expect(service.getSettings()).rejects.toBeInstanceOf(
      AuthenticationError,
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("maps server-side 401 responses to AuthenticationError", async () => {
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      mock(() =>
        Promise.resolve(response({ error: "unauthorized" }, 401)),
      ) as unknown as typeof fetch,
    );

    await expect(service.getSettings()).rejects.toBeInstanceOf(
      AuthenticationError,
    );
  });
});

describe("getAccountsUrl", () => {
  it("selects dev accounts while explicit overrides remain independent", () => {
    expect(getAccountsUrl({ GITHITS_ENV: "dev" })).toBe(
      "https://zcwquvryvmjuwckxdevg.supabase.co",
    );
    for (const selector of [undefined, "", "   ", "prod"]) {
      expect(getAccountsUrl({ GITHITS_ENV: selector })).toBe(
        DEFAULT_ACCOUNTS_URL,
      );
    }
    expect(
      getAccountsUrl({
        GITHITS_ENV: "dev",
        GITHITS_ACCOUNTS_URL: "http://localhost:4000",
      }),
    ).toBe("http://localhost:4000");
    expect(() => getAccountsUrl({ GITHITS_ENV: "invalid" })).toThrow(
      "GITHITS_ENV",
    );
    expect(() =>
      getAccountsUrl({ GITHITS_ENV: "dev", GITHITS_ACCOUNTS_URL: "" }),
    ).toThrow("GITHITS_ACCOUNTS_URL");
  });

  it("defaults to the production accounts origin", () => {
    expect(getAccountsUrl({})).toBe(DEFAULT_ACCOUNTS_URL);
  });

  it("supports a secure development override", () => {
    expect(
      getAccountsUrl({
        GITHITS_ACCOUNTS_URL: "https://accounts.example.test",
      }),
    ).toBe("https://accounts.example.test");
  });

  it("rejects insecure non-loopback overrides", () => {
    expect(() =>
      getAccountsUrl({ GITHITS_ACCOUNTS_URL: "http://attacker.test" }),
    ).toThrow("GITHITS_ACCOUNTS_URL");
  });
});

it.each([
  [502, "BACKEND_ERROR"],
  [400, "INVALID_ARGUMENT"],
  [403, "ACCESS_DENIED"],
  [0, "NETWORK"],
] as const)("classifies Accounts failure %i", async (status, code) => {
  const service = new SettingsServiceImpl(
    DEFAULT_ACCOUNTS_URL,
    createMockTokenProvider(),
    (async () =>
      status
        ? response({}, status)
        : new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new TypeError("reset"));
              },
            }),
          )) as unknown as typeof fetch,
  );
  await expect(service.getSettings()).rejects.toMatchObject({
    code,
    retryable: status === 502 || !status,
  });
});

it("retains the Accounts retry window", async () => {
  const fetchFn = mock(
    async () =>
      new Response(null, { status: 429, headers: { "Retry-After": "9" } }),
  );
  const service = new SettingsServiceImpl(
    DEFAULT_ACCOUNTS_URL,
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  await expect(service.getSettings()).rejects.toMatchObject({
    status: 429,
    retryAfterSeconds: 9,
  });
});

it.each([
  [401, { source: "server" }],
  [429, { status: 429, retryAfterSeconds: 14 }],
  [403, { code: "ACCESS_DENIED", retryable: false }],
  [404, { code: "NOT_FOUND", retryable: false }],
] as const)(
  "keeps Accounts %i when the error body breaks",
  async (status, expected) => {
    const result = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError("reset"));
        },
      }),
      { status, headers: { "Retry-After": "14" } },
    );
    const service = new SettingsServiceImpl(
      DEFAULT_ACCOUNTS_URL,
      createMockTokenProvider(),
      (async () => result) as unknown as typeof fetch,
    );
    await expect(service.getSettings()).rejects.toMatchObject(expected);
  },
);
