/** System event receipts are based on committed recommendations, not a model's claim. */
export const evaluationReplies = {
  zh: {
    initialize: '补全已启用职责缺少的路由推荐和思考强度。',
    success: '已更新 {n}/{total} 项策略与职责组合的自动推荐。手动设置未改动。',
    interrupted: '评估已中断。原有设置未变。',
    changed: '模型清单或设置已变更，请按新清单重新评估。',
    missing: '模型未提交可用的推荐。原有设置未变。',
    empty: '模型未返回推荐或正文。原有设置未变。',
    timeout: '评估超时。原有设置未变。',
    failure: '评估未完成，未保存本次推荐。可查看工作过程后重试。',
    single: '没有需要比较的模型组合或思考档位。',
  },
  en: {
    initialize: 'Fill in missing route and effort recommendations for enabled duties.',
    success: 'Updated automatic recommendations for {n}/{total} strategy and duty pairs. Manual settings are unchanged.',
    interrupted: 'Evaluation was interrupted. Previous settings were kept.',
    changed: 'Models or settings changed. Re-evaluate with the new catalog.',
    missing: 'The Router submitted no valid recommendations. Previous settings were kept.',
    empty: 'The model returned neither recommendations nor text. Previous settings were kept.',
    timeout: 'Evaluation timed out. Previous settings were kept.',
    failure: 'Evaluation did not finish. No recommendations were saved. Check the activity before retrying.',
    single: 'There are no model combinations or reasoning levels to compare.',
  },
}
