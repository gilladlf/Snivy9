"use strict";
// page-bot/errors.js — error types for the Facebook Page transport.
// Zero dependencies, no repo imports.

class PageTransportError extends Error {
	constructor(message, code = "PAGE_TRANSPORT_UNSUPPORTED") {
		super(message);
		this.name = "PageTransportError";
		this.code = code;
	}
}

class GraphApiError extends Error {
	constructor(message, { status, code, subcode } = {}) {
		super(message);
		this.name = "GraphApiError";
		this.status = status;
		this.code = code;
		this.subcode = subcode;
	}
}

module.exports = { PageTransportError, GraphApiError };
