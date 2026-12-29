"""Pure text operations on one memory store."""

from app.services.memory_tool import apply_operations, join_file, split_file


def test_split_file_separates_the_header_from_entries():
    text = "# USER.md — who the user is\n\n# Comment.\nUser is 32.\n§\nUser likes popcorn."
    header, entries = split_file(text)
    assert header == "# USER.md — who the user is\n\n# Comment.\n"
    assert entries == ["User is 32.", "User likes popcorn."]


def test_join_file_reproduces_the_split_text():
    text = "# USER.md\n\nUser is 32.\n§\nUser likes popcorn.\n"
    header, entries = split_file(text)
    assert join_file(header, entries) == text


def test_add_then_usage_reports_the_rendered_file_length():
    # header (11) + "User is 32." (11) + "\n§\n" (3) + "User likes popcorn." (19)
    # + the file's final newline (1)
    text = "# USER.md\n\nUser is 32."
    out = apply_operations(
        text, 1400, "user", [{"action": "add", "content": "User likes popcorn."}]
    )
    assert out["success"] is True
    assert out["usage"] == "45/1400"
    assert out["entries"] == ["User is 32.", "User likes popcorn."]


def test_exact_duplicate_is_a_no_op():
    out = apply_operations(
        "# H\n\nUser is 32.", 1400, "user", [{"action": "add", "content": "User is 32."}]
    )
    assert out["success"] is True
    assert out["duplicate"] is True
    assert out["usage"] == "16/1400"


def test_patch_replaces_only_the_span():
    text = "# H\n\nUser is 32.§User likes popcorn."
    out = apply_operations(
        text, 1400, "user", [{"action": "patch", "old_text": "32", "content": "33"}]
    )
    assert out["success"] is True
    assert out["entries"] == ["User is 33.", "User likes popcorn."]


def test_patch_keeps_the_rest_of_a_two_fact_entry():
    text = "# H\n\nLives in Rome. Works at Acme."
    out = apply_operations(
        text, 1400, "user", [{"action": "patch", "old_text": "Rome", "content": "Milan"}]
    )
    assert out["success"] is True
    assert out["entries"] == ["Lives in Milan. Works at Acme."]


def test_patch_rejects_old_text_that_occurs_twice_in_the_entry():
    out = apply_operations(
        "# H\n\nLikes tea and tea.",
        1400,
        "user",
        [{"action": "patch", "old_text": "tea", "content": "coffee"}],
    )
    assert out["success"] is False
    assert "more specific" in out["error"]


def test_remove_deletes_the_matched_entry():
    out = apply_operations(
        "# H\n\nUser is 32.§User likes popcorn.",
        1400,
        "user",
        [{"action": "remove", "old_text": "POPCORN"}],
    )
    assert out["success"] is True
    assert out["entries"] == ["User is 32."]


def test_ambiguous_old_text_errors():
    text = "# H\n\nUser likes tea.§User likes tea a lot."
    out = apply_operations(text, 1400, "user", [{"action": "remove", "old_text": "likes tea"}])
    assert out["success"] is False
    assert "more specific" in out["error"]


def test_no_match_errors_with_the_current_entries():
    out = apply_operations(
        "# H\n\nUser is 32.", 1400, "user", [{"action": "remove", "old_text": "unicorn"}]
    )
    assert out["success"] is False
    assert "unicorn" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_overflow_errors_with_current_entries_and_shortfall():
    text = "# H\n\n" + "x" * 30
    out = apply_operations(text, 40, "user", [{"action": "add", "content": "y" * 10}])
    assert out["success"] is False
    assert "free" in out["error"]
    assert out["current_entries"] == ["x" * 30]


def test_batch_is_all_or_nothing():
    text = "# H\n\nUser is 32."
    ops = [{"action": "add", "content": "A"}, {"action": "remove", "old_text": "nope"}]
    out = apply_operations(text, 1400, "user", ops)
    assert out["success"] is False and out["applied"] == []


def test_batch_that_removes_and_adds_checks_only_the_final_state():
    text = "# H\n\n" + "x" * 30
    ops = [{"action": "remove", "old_text": "x" * 30}, {"action": "add", "content": "y" * 30}]
    out = apply_operations(text, 40, "user", ops)
    assert out["success"] is True
    assert out["entries"] == ["y" * 30]
    assert out["usage"] == "36/40"


def test_entry_over_500_chars_is_refused():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "x" * 501}])
    assert out["success"] is False
    assert "500" in out["error"]


def test_control_characters_are_refused():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "bad\x00fact"}])
    assert out["success"] is False


def test_add_rejects_content_containing_the_separator():
    text = "# H\n\nUser is 32."
    out = apply_operations(text, 1400, "user", [{"action": "add", "content": "a§b"}])
    assert out["success"] is False
    assert "cannot contain §" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_patch_rejects_content_containing_the_separator():
    text = "# H\n\nUser is 32."
    out = apply_operations(
        text, 1400, "user", [{"action": "patch", "old_text": "32", "content": "3§3"}]
    )
    assert out["success"] is False
    assert "cannot contain §" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_add_rejects_a_line_that_starts_with_a_header_marker():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "#Fact"}])
    assert out["success"] is False
    assert "starting with '#'" in out["error"]


def test_patch_rejects_content_with_a_header_marker_after_whitespace():
    text = "# H\n\nUser is 32."
    out = apply_operations(
        text,
        1400,
        "user",
        [{"action": "patch", "old_text": "32", "content": "33\n  # hidden"}],
    )
    assert out["success"] is False
    assert "starting with '#'" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_adding_to_a_header_only_store_round_trips():
    header = "# H\n\n"
    assert split_file(header) == (header, [])
    out = apply_operations(header, 1400, "user", [{"action": "add", "content": "Fact."}])
    assert out["success"] is True
    assert split_file(join_file(header, out["entries"])) == (header, ["Fact."])


def test_usage_counts_characters_not_bytes():
    text = "# H\n\nCafé fact."
    header, entries = split_file(text)
    out = apply_operations(text, 1400, "user", [{"action": "add", "content": "Loves 🎉"}])
    assert out["success"] is True
    rendered = join_file(header, out["entries"])
    assert len(rendered.encode("utf-8")) > len(rendered)
    assert out["usage"] == f"{len(rendered)}/1400"


def test_join_file_adds_a_missing_newline_after_the_header():
    text = join_file("# H", ["fact"])
    header, entries = split_file(text)
    assert header == "# H\n"
    assert entries == ["fact"]
