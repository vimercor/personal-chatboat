/**
 * jsdom has no layout: Range#getClientRects and Range#getBoundingClientRect are
 * missing, and CodeMirror calls them from its measure loop in a
 * requestAnimationFrame — after the test body, as an unhandled TypeError.
 * Stubbing them once here keeps every test file quiet.
 */
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
