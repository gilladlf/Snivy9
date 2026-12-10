const { db, utils, GoatBot } = global;
const { config } = GoatBot;
const { log, getText } = utils;
const { threadIndex, userIndex } = require("../../func/arrayIndex.js");
const { creatingThreadData, creatingUserData } = global.client.database;

// Thread and user creation are independent (different collections, no shared
// state), so they run concurrently: a first message from a new thread + new
// user used to pay both round trips sequentially (~2x one create). Each
// branch keeps its own error handling; a thread failure no longer skips the
// user check (the old code returned from the whole function when the thread
// already existed or had errored, so the user branch never ran for known
// threads — users were only created later, downstream in handlerEvents).
async function checkThreadData(threadsData, threadID) {
	if (!threadID)
		return;
	try {
		if (global.temp.createThreadDataError.has(threadID))
			return;

		const findInCreatingThreadData = creatingThreadData.find(t => t.threadID == threadID);
		if (!findInCreatingThreadData) {
			if (threadIndex.has(threadID))
				return;

			const threadData = await threadsData.create(threadID);
			log.info("DATABASE", `New Thread: ${threadID} | ${threadData.threadName} | ${config.database.type}`);
			// create() already fetched fresh thread info (getThreadInfo), so
			// the first-message refresh in handlerEvents would fetch the same
			// data a second time. Mark it received here to skip that refresh.
			global.db.receivedTheFirstMessage[threadID] = true;
		}
		else {
			await findInCreatingThreadData.promise;
		}
	}
	catch (err) {
		if (err.name != "DATA_ALREADY_EXISTS") {
			global.temp.createThreadDataError.add(threadID);
			log.err("DATABASE", getText("handlerCheckData", "cantCreateThread", threadID), err);
		}
	}
}

async function checkUserData(usersData, senderID) {
	if (!senderID)
		return;
	try {
		const findInCreatingUserData = creatingUserData.find(u => u.userID == senderID);
		if (!findInCreatingUserData) {
			if (userIndex.has(senderID))
				return;

			const userData = await usersData.create(senderID);
			log.info("DATABASE", `New User: ${senderID} | ${userData.name} | ${config.database.type}`);
		}
		else {
			await findInCreatingUserData.promise;
		}
	}
	catch (err) {
		if (err.name != "DATA_ALREADY_EXISTS")
			log.err("DATABASE", getText("handlerCheckData", "cantCreateUser", senderID), err);
	}
}

module.exports = async function (usersData, threadsData, event) {
	const { threadID } = event;
	const senderID = event.senderID || event.author || event.userID;

	await Promise.all([
		checkThreadData(threadsData, threadID),
		checkUserData(usersData, senderID)
	]);
};
