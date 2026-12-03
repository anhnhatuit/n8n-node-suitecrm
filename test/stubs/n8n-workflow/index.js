class NodeOperationError extends Error { constructor(node, e, o = {}) { super(e?.message || e); this.itemIndex = o.itemIndex; this.description = o.description; } }
module.exports = { NodeOperationError };
