/* ClassFlow 部署坐标覆盖 · 必须在 classflow-config.js 之前加载
   ---------------------------------------------------------
   用途：把课堂数据仓指向本机使用者自己建的 GitHub 仓库。
   配置层（classflow-config.js）的 resolve() 会读取本文件写入的
   window.ClassFlowConfigInject，并在 DEFAULTS 允许的键上覆盖默认值，
   因此无需改动源码默认坐标，也不影响自测基线里的默认值断言。

   安全边界：
   1) 这里只允许写「学生/教师自建的数据仓」，严禁填生产坐标
      （生产为 DSDH-Python/ISAD，逻辑层 productionRisk 会一票否决并拒绝启动写入）。
   2) 本文件不含任何令牌。令牌只在界面层输入框录入，仅存 sessionStorage。
   3) 换仓库时只改下面两行即可，页面无需重新生成。 */
(function (g) {
  g.ClassFlowConfigInject = {
    ghOwner: "CRH2A2007",   /* GitHub 归属（用户名或组织名） */
    ghRepo: "7585"          /* 自建数据仓库名（非生产教材仓库） */
  };
})(typeof window !== "undefined" ? window : this);
