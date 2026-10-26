/**
 * 「等你处理」的全部来源：每类一个文件，各自在顶层 registerDecisionSource。新来源在这里加一行 import（契约 §4）。
 * 决策台（../service.ts）第一次用到时 import 这个文件。
 */
import "./approval.ts";
import "./question.ts";
import "./rule-action.ts";
import "./review.ts";
import "./setup-request.ts";
import "./paused.ts";
import "./uncertified-metric.ts";
import "./ontology-change.ts";
import "./learned.ts";
import "./suggestion.ts";
