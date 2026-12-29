"""Typed events yielded by a streaming provider.

The provider no longer yields bare strings: text and each fragment of a tool
call are distinct events, so the chat loop can tell an answer from a request to
act. Tool-call fragments are reassembled by :class:`ToolCallAccumulator`.
"""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class TextDelta:
    """A piece of assistant text, safe to append to the reply."""

    text: str


@dataclass(frozen=True)
class ToolCallDelta:
    """One streamed fragment of a tool call.

    ``id`` and ``name`` arrive only with the first fragment for an ``index``;
    later fragments carry just the next ``arguments`` piece.
    """

    index: int
    id: str | None = None
    name: str | None = None
    arguments: str = ""


@dataclass(frozen=True)
class ToolCall:
    """A fully reassembled tool call, ready to execute."""

    id: str
    name: str
    arguments: str


@dataclass
class _PartialCall:
    id: str | None = None
    name: str | None = None
    arguments: list[str] = field(default_factory=list)


class ToolCallAccumulator:
    """Collect :class:`ToolCallDelta` fragments into whole :class:`ToolCall`s.

    Fragments are matched by ``index`` because parallel calls in one round
    stream interleaved; the returned calls are ordered by that index.
    """

    def __init__(self) -> None:
        self._partials: dict[int, _PartialCall] = {}

    def feed(self, event: ToolCallDelta) -> None:
        partial = self._partials.setdefault(event.index, _PartialCall())
        if event.id is not None:
            partial.id = event.id
        if event.name is not None:
            partial.name = event.name
        partial.arguments.append(event.arguments)

    def calls(self) -> list[ToolCall]:
        return [
            ToolCall(
                id=partial.id or "",
                name=partial.name or "",
                arguments="".join(partial.arguments),
            )
            for _, partial in sorted(self._partials.items())
        ]
