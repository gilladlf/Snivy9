/**
 * O(1) lookups over the bot's in-memory data arrays (global.db.allThreadData /
 * allUserData), which the controllers mutate in three ways:
 *   - create: push()          (array grows)
 *   - update: arr[index] = x  (same index, new object — in-place replacement)
 *   - delete: splice()        (array shrinks, indices shift)
 *
 * The index caches ID -> array INDEX (never the object itself), so an in-place
 * replacement stays correct: the cached slot always yields the CURRENT object.
 * The index is rebuilt whenever the array reference or length changes, and
 * every hit is verified against the slot's current contents — a wrong hit is
 * impossible; the worst case is one rebuild (still correct, just slower).
 *
 * This replaces the per-message linear scans (Array.find/.some over up to
 * thousands of threads/users) that ran 4-5 times per incoming event.
 */
"use strict";

function createArrayIndex(getArray, keyField) {
	let cachedArray = null;
	let cachedLength = -1;
	const index = new Map();

	function rebuild(arr) {
		index.clear();
		for (let i = 0; i < arr.length; i++) {
			const id = arr[i] ? arr[i][keyField] : undefined;
			if (id !== undefined && id !== null)
				index.set(String(id), i);
		}
		cachedArray = arr;
		cachedLength = arr.length;
	}

	function get(id) {
		const arr = getArray();
		if (!Array.isArray(arr))
			return undefined;
		if (arr !== cachedArray || arr.length !== cachedLength)
			rebuild(arr);
		const i = index.get(String(id));
		if (i === undefined)
			return undefined;
		const item = arr[i];
		if (item && String(item[keyField]) === String(id))
			return item;
		// Slot changed underneath us (should not happen given the length +
		// reference checks) — rebuild once and retry instead of guessing.
		rebuild(arr);
		const j = index.get(String(id));
		return j === undefined ? undefined : arr[j];
	}

	return {
		get,
		has(id) {
			return get(id) !== undefined;
		}
	};
}

// Singletons over the bot's global data arrays. The getters are lazy, so this
// module can be required before global.db exists; lookups happen at event time.
const threadIndex = createArrayIndex(() => global.db && global.db.allThreadData, "threadID");
const userIndex = createArrayIndex(() => global.db && global.db.allUserData, "userID");

module.exports = { createArrayIndex, threadIndex, userIndex };
