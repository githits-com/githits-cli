import copyStyles from "../../crates/githits/src/auth/callback-pages/copy-controls.css" with {
  type: "text",
};
import copyIcons from "../../crates/githits/src/auth/callback-pages/copy-icons.html.tmpl" with {
  type: "text",
};
import copyScript from "../../crates/githits/src/auth/callback-pages/copy-script.html.tmpl" with {
  type: "text",
};
import errorCodeTemplate from "../../crates/githits/src/auth/callback-pages/error-code.html.tmpl" with {
  type: "text",
};
import failurePage from "../../crates/githits/src/auth/callback-pages/failure.html.tmpl" with {
  type: "text",
};
import retryAction from "../../crates/githits/src/auth/callback-pages/retry-action.html.tmpl" with {
  type: "text",
};
import successPage from "../../crates/githits/src/auth/callback-pages/success.html.tmpl" with {
  type: "text",
};
import wordmark from "../../crates/githits/src/auth/callback-pages/wordmark.html.tmpl" with {
  type: "text",
};

const shared = {
  copyIcons: copyIcons.trimEnd(),
  copyStyles: copyStyles.trimEnd(),
  copyScript: copyScript.trimEnd(),
  wordmark: wordmark.trimEnd(),
};

/** Render authored markers once so a value containing a marker stays literal. */
function render(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template
    .trimEnd()
    .replace(
      /\{\{([a-zA-Z]+)\}\}/g,
      (marker, name: string) => values[name] ?? marker,
    );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const RETRY_CTA = render(retryAction, { copyIcons: shared.copyIcons });

export function successHtml(title = "You're signed in"): string {
  return render(successPage, {
    ...shared,
    title: escapeHtml(title),
  });
}

export function errorHtml(
  error: string,
  errorCode?: string,
  ctaHtml?: string,
): string {
  const errorCodeHtml = errorCode
    ? render(errorCodeTemplate, { code: escapeHtml(errorCode) })
    : "";
  return render(failurePage, {
    ...shared,
    message: escapeHtml(error),
    errorCode: errorCodeHtml,
    action: ctaHtml ?? "",
  });
}
