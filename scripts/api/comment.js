const constants = require("../config/constants");
const { requestApi, pollTaskResult } = require("../utils/request");
const { pickCost, requireTaskId } = require("../utils/cost");
const { SkillError } = require("../utils/errors");
const { formatCreateTime } = require("../utils/time");
const { profileUrl } = require("../validate/url");

function processCommentResults(data) {
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const item of data) {
    if (!item || typeof item !== "object" || !item.cid) continue;
    const processed = { ...item };
    const userUrl = profileUrl(item.user_uid);
    if (userUrl) processed.user_url = userUrl;
    const timeText = formatCreateTime(item.create_time);
    if (timeText) processed.create_time_str = timeText;
    out.push(processed);
  }
  return out;
}

/**
 * @returns {Promise<string>} Create 成功时的任务 uuid
 */
async function createCommentTask(token, url, limit) {
  const response = await requestApi(
    "POST",
    "/api/tiktok/comment/url",
    { _: Date.now() },
    { url, limit },
    token,
    constants.CREATE_MAX_ATTEMPTS,
    "创建任务",
  );
  return requireTaskId(response);
}

/**
 * 按任务 id 获取评论结果
 * @param {string} token
 * @param {string} taskId
 * @returns {Promise<{ results: Array, cost?: number }>}
 */
async function getCommentTask(token, taskId) {
  const response = await pollTaskResult(
    "/api/tiktok/comment/info",
    { id: taskId },
    token,
    "查询任务",
  );
  const cost = pickCost(response);
  if (!Array.isArray(response.data)) {
    throw new SkillError("API_ERROR", "评论结果格式错误: data 不是数组", true);
  }
  return { results: processCommentResults(response.data), cost };
}

module.exports = {
  createCommentTask,
  getCommentTask,
};
