const constants = require("../config/constants");
const { requestApi, pollTaskResult } = require("../utils/request");
const { pickCost, requireTaskId } = require("../utils/cost");
const { SkillError } = require("../utils/errors");
const { formatCreateTime } = require("../utils/time");
const { profileUrl } = require("../validate/url");

function processSearchResults(data) {
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const item of data) {
    if (!item || typeof item !== "object" || !item.aweme_id) continue;
    const processed = { ...item };
    const authorUrl = profileUrl(item.author_uid);
    if (authorUrl) processed.author_url = authorUrl;
    const timeText = formatCreateTime(item.create_time);
    if (timeText) processed.create_time_str = timeText;
    out.push(processed);
  }
  return out;
}

/**
 * @param {string} [region] 已规范化的 ISO alpha-2；空则不传（与未限定一致）
 * @returns {Promise<string>} Create 成功时的任务 uuid
 */
async function createSearchTask(token, keyword, sort, time, limit, region) {
  const body = {
    keyword,
    sort_type: sort,
    publish_time: time,
    limit,
  };
  if (region) body.region = region;
  const response = await requestApi(
    "POST",
    "/api/tiktok/search/keyword",
    { _: Date.now() },
    body,
    token,
    constants.CREATE_MAX_ATTEMPTS,
    "创建任务",
  );
  return requireTaskId(response);
}

/**
 * 按任务 id 获取搜索结果
 * @param {string} token
 * @param {string} taskId
 * @returns {Promise<{ results: Array, cost?: number }>}
 */
async function getSearchTask(token, taskId) {
  const response = await pollTaskResult(
    "/api/tiktok/search/info",
    { id: taskId },
    token,
    "查询任务",
  );
  const cost = pickCost(response);
  if (!Array.isArray(response.data)) {
    throw new SkillError("API_ERROR", "搜索结果格式错误: data 不是数组", true);
  }
  return { results: processSearchResults(response.data), cost };
}

module.exports = {
  createSearchTask,
  getSearchTask,
};
