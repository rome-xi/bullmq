--[[
  Wrap an add-job return value.

  When reportStored is set, callers receive {jobId, stored} so they can tell a
  newly stored job (stored = 1) from a duplicate or deduplicated id (stored = 0).
  Negative numeric codes are errors and are never wrapped. Other language ports
  omit reportStored and keep receiving a plain jobId.
]]
local function addJobResult(jobIdOrCode, stored, reportStored)
  if type(jobIdOrCode) == "number" then
    return jobIdOrCode
  end
  if reportStored then
    return {jobIdOrCode, stored}
  end
  return jobIdOrCode
end
