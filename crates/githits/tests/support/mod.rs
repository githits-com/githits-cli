use std::path::PathBuf;

/// The preview job sets this after extraction so its wire tests use the archive bytes.
pub fn preview_test_binary() -> PathBuf {
    std::env::var_os("GITHITS_PREVIEW_TEST_BIN").map_or_else(
        || PathBuf::from(env!("CARGO_BIN_EXE_githits")),
        PathBuf::from,
    )
}
