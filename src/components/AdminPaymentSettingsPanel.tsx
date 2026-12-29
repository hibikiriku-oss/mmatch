
"use client";

import { useCallback, useEffect, useState } from "react";
import AdminCoinRefundLiabilitiesPanel from "@/components/AdminCoinRefundLiabilitiesPanel";
import {
  getAdminAuthorizationHeaders,
  recoverAdminLiffAfterUnauthorized,
  clearAdminLiffUnauthorizedRecovery,
} from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";

type Settings = { coin_purchase_enabled: boolean };
type IncidentAction = {
  id: string;
  admin_line_user_id: string;
  action_type: "under_review" | "resolved" | "dismissed";
  note: string;
  created_at: string;
};
type RelatedOrder = {
  id: string;
  payer_user_id: string;
  status: string;
  coin_amount: number;
  amount_jpy: number;
  created_at: string;
  stripe_refund_amount_jpy: number;
  stripe_payment_intent_id: string | null;
  stripe_dispute_id: string | null;
  stripe_dispute_status: string | null;
  stripe_disputed_amount_jpy: number | null;
  stripe_dispute_funds_state: string | null;
};
type Incident = {
  id: string;
  payment_order_id: string;
  incident_type: string;
  stripe_payment_intent_id: string | null;
  amount_jpy: number;
  currency: string;
  details: Record<string, unknown> | null;
  resolution_status: "open" | "under_review" | "resolved" | "dismissed";
  financial_status: "unreconciled" | "reconciled";
  financial_reconciled_at: string | null;
  created_at: string;
  resolved_at: string | null;
  payment_orders: RelatedOrder | RelatedOrder[] | null;
  stripe_payment_incident_actions: IncidentAction[] | null;
};
type StaleOrder = {
  id: string;
  payer_user_id: string;
  amount_jpy: number;
  coin_amount: number;
  created_at: string;
};
type WalletState = {
  payment_order_id: string;
  target_coin_amount: number;
  reversed_coin_amount: number;
  debt_remaining: number;
  unfulfilled_paid_amount_jpy: number;
  last_action: string;
  last_stripe_status: string | null;
  last_funds_state: string | null;
};
type WalletAction = "refund" | "dispute_lost" | "dispute_won" | "dispute_no_funds";
type WebhookEvent = {
  id: string;
  stripe_event_id: string;
  event_type: string;
  processing_status: "failed" | "ignored";
  error_message: string | null;
  received_at: string;
  processed_at: string | null;
  attempt_count: number;
  livemode: boolean | null;
  api_version: string | null;
  payment_type: string | null;
  payment_order_id: string | null;
  ignored_reason_code: string | null;
};
type IncidentFilter = "all" | "open" | "under_review" | "resolved" | "dismissed";
type IncidentActionType = "under_review" | "resolved" | "dismissed";

const STATUS_LABELS: Record<IncidentFilter, string> = {
  all: "すべて",
  open: "未対応",
  under_review: "確認中",
  resolved: "対応済み",
  dismissed: "対象外",
};

const ACTION_LABELS: Record<IncidentActionType, string> = {
  under_review: "確認中にする",
  resolved: "対応済みにする",
  dismissed: "対象外にする",
};

async function adminFetch(url: string, init: RequestInit = {}) {
  const authHeaders = await getAdminAuthorizationHeaders();
  const headers = new Headers(init.headers);

  for (const [key, value] of Object.entries(authHeaders)) {
    headers.set(key, value);
  }

  const response = await fetch(url, {
    ...init,
    headers,
    cache: init.cache ?? "no-store",
  });

  if (response.status === 401) {
    recoverAdminLiffAfterUnauthorized();
  } else if (response.ok) {
    clearAdminLiffUnauthorizedRecovery();
  }

  return response;
}

function getOrder(value: Incident["payment_orders"]): RelatedOrder | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function isRefundDisputeIncident(value: string) {
  return (
    value.startsWith("refund:") ||
    value.startsWith("charge_refunded:") ||
    value.startsWith("dispute:") ||
    value.startsWith("refund_reconciliation:") ||
    value.startsWith("dispute_reconciliation:")
  );
}

function getIncidentLabel(value: string) {
  if (value.startsWith("charge_refunded:")) return "返金集計（Charge）";
  if (value.startsWith("refund_reconciliation:")) return "返金Webhook照合失敗";
  if (value.startsWith("refund:")) return "個別Refund";
  if (value.startsWith("dispute_reconciliation:")) return "紛争Webhook照合失敗";
  if (value.startsWith("checkout_reconciliation:")) return "決済完了Webhook照合失敗";
  if (value.startsWith("dispute:")) return "チャージバック・紛争";
  if (value === "paid_after_account_withdrawal") return "退会後の決済";
  return value;
}

type ReadOnlySessionLookup = {
  completeSearch: boolean;
  matchCount: number;
  message: string;
  sessions: Array<{
    id: string;
    status: string | null;
    payment_status: string | null;
    amount_total: number | null;
    currency: string | null;
    created: number | null;
    expires_at: number | null;
    payment_order_id: string | null;
    client_reference_id: string | null;
    payment_type: string | null;
  }>;
};

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("ja-JP");
}

export default function AdminPaymentSettingsPanel({ token }: { token: string }) {
  const [enabled, setEnabled] = useState(false);
  const [monthlyLimit, setMonthlyLimit] = useState("5000");
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [operationResult, setOperationResult] = useState<{ kind: "success" | "error" | "info"; title: string; message: string } | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [incidentPage, setIncidentPage] = useState(1);
  const [incidentTotal, setIncidentTotal] = useState(0);
  const [incidentHasMore, setIncidentHasMore] = useState(false);
  const [incidentFilter, setIncidentFilter] = useState<IncidentFilter>("open");
  const [incidentLoading, setIncidentLoading] = useState(false);
  const [incidentSavingId, setIncidentSavingId] = useState("");
  const [incidentNotes, setIncidentNotes] = useState<Record<string, string>>({});
  const [incidentError, setIncidentError] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<WebhookEvent[]>([]);
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [webhookError, setWebhookError] = useState("");
  const [staleOrders, setStaleOrders] = useState<StaleOrder[]>([]);
  const [walletStates, setWalletStates] = useState<Record<string, WalletState | null>>({});
  const [debtAmounts, setDebtAmounts] = useState<Record<string, string>>({});
  const [debtNotes, setDebtNotes] = useState<Record<string, string>>({});
  const [debtReferences, setDebtReferences] = useState<Record<string, string>>({});
  const [staleOrdersLoading, setStaleOrdersLoading] = useState(false);
  const [staleOrdersError, setStaleOrdersError] = useState("");
  const [readOnlyLookupLoadingId, setReadOnlyLookupLoadingId] = useState("");
  const [readOnlyLookupResults, setReadOnlyLookupResults] = useState<
    Record<string, ReadOnlySessionLookup>
  >({});
  const [readOnlyLookupError, setReadOnlyLookupError] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const response = await adminFetch("/api/admin/payment-settings");
      const data = await response.json();

      if (!response.ok || !data.settings) {
        throw new Error(data.error || "設定を取得できませんでした。");
      }

      setEnabled(data.settings.coin_purchase_enabled === true);
      setMonthlyLimit(String(data.settings.monthly_coin_purchase_limit_jpy ?? 5000));
      setConfigured(data.stripeConfigured === true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "設定を取得できませんでした。");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadIncidents = useCallback(async () => {
    setIncidentLoading(true);
    setIncidentError("");

    try {
      const response = await adminFetch(
        `/api/admin/stripe-incidents?status=${incidentFilter}&page=${incidentPage}&pageSize=25`
      );
      const data = await response.json();

      if (!response.ok || !Array.isArray(data.incidents)) {
        throw new Error(data.error || "決済事故一覧を取得できませんでした。");
      }

      setIncidents(data.incidents as Incident[]);
      setIncidentTotal(typeof data.total === "number" ? data.total : data.incidents.length);
      setIncidentHasMore(data.hasMore === true);
    } catch (e) {
      setIncidentError(e instanceof Error ? e.message : "決済事故一覧を取得できませんでした。");
    } finally {
      setIncidentLoading(false);
    }
  }, [incidentFilter, incidentPage]);

  const loadStaleOrders = useCallback(async () => {
    setStaleOrdersLoading(true);
    setStaleOrdersError("");

    try {
      const response = await adminFetch("/api/admin/payment-orders/stale-pending");
      const data = await response.json();

      if (!response.ok || !Array.isArray(data.orders)) {
        throw new Error(data.error || "未完了注文一覧を取得できませんでした。");
      }

      setStaleOrders(data.orders as StaleOrder[]);
    } catch (e) {
      setStaleOrdersError(e instanceof Error ? e.message : "未完了注文一覧を取得できませんでした。");
    } finally {
      setStaleOrdersLoading(false);
    }
  }, []);
  async function lookupStripeSessionsReadOnly(orderId: string) {
    if (readOnlyLookupLoadingId) return;

    setReadOnlyLookupLoadingId(orderId);
    setReadOnlyLookupError("");

    try {
      const response = await adminFetch(
        `/api/admin/payment-orders/${orderId}/reconcile-session`
      );
      const data = await response.json();

      if (!response.ok || !data.success || data.readOnly !== true) {
        throw new Error(data.error || "読み取り専用Stripe照合に失敗しました。");
      }

      setReadOnlyLookupResults((current) => ({
        ...current,
        [orderId]: data as ReadOnlySessionLookup,
      }));
    } catch (e) {
      setReadOnlyLookupError(
        e instanceof Error ? e.message : "読み取り専用Stripe照合に失敗しました。"
      );
    } finally {
      setReadOnlyLookupLoadingId("");
    }
  }
  async function reconcileStaleOrder(orderId: string) {
    const note = (incidentNotes[orderId] ?? "").trim();

    if (!note) {
      setStaleOrdersError("Stripe照合内容を記録してください。");
      return;
    }

    if (incidentSavingId) return;

    const confirmed = window.confirm(
      "Stripe APIで注文作成時刻以降のCheckout Session一覧をページングして全件検索します。一致Sessionがなければ注文を終了し、一致Sessionがあれば注文に紐付けます。続行しますか？"
    );

    if (!confirmed) return;

    setIncidentSavingId(orderId);
    setStaleOrdersError("");

    try {
      const response = await adminFetch(
        `/api/admin/payment-orders/${orderId}/reconcile-session`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "未完了注文を照合できませんでした。");
      }

      setIncidentNotes((current) => ({ ...current, [orderId]: "" }));
      await loadStaleOrders();
    } catch (e) {
      setStaleOrdersError(e instanceof Error ? e.message : "未完了注文を照合できませんでした。");
    } finally {
      setIncidentSavingId("");
    }
  }

  const loadWebhookEvents = useCallback(async () => {
    setWebhookLoading(true);
    setWebhookError("");

    try {
      const response = await adminFetch(
        "/api/admin/stripe-webhook-events?page=1&pageSize=50"
      );
      const data = await response.json();

      if (!response.ok || !Array.isArray(data.events)) {
        throw new Error(data.error || "Webhook確認一覧を取得できませんでした。");
      }

      setWebhookEvents(data.events as WebhookEvent[]);
    } catch (e) {
      setWebhookError(e instanceof Error ? e.message : "Webhook確認一覧を取得できませんでした。");
    } finally {
      setWebhookLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadIncidents();
  }, [loadIncidents]);

  useEffect(() => {
    void loadWebhookEvents();
  }, [loadWebhookEvents]);

  useEffect(() => {
    void loadStaleOrders();
  }, [loadStaleOrders]);

  async function save() {
    if (saving) return;

    if (enabled && !configured) {
      setError("Stripe環境変数が未設定のため有効化できません。");
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");

    try {
      const response = await adminFetch("/api/admin/payment-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          coin_purchase_enabled: enabled,
          monthly_coin_purchase_limit_jpy: Number(monthlyLimit),
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.settings) {
        throw new Error(data.error || "設定を保存できませんでした。");
      }

      setMonthlyLimit(String(data.settings.monthly_coin_purchase_limit_jpy ?? monthlyLimit));

      const cleanup = data.sessionCleanup as {
        attempted?: number;
        expired?: number;
        completed?: number;
        unresolved?: number;
      } | null;

      const message = cleanup
        ? `コイン購入設定を保存しました。既存Session失効：${cleanup.expired ?? 0}件、決済完了済み：${cleanup.completed ?? 0}件、未確認：${cleanup.unresolved === -1 ? "Stripe環境未設定" : cleanup.unresolved === -2 ? "全件確認できず（要再確認）" : `${cleanup.unresolved ?? 0}件`}`
        : "コイン購入設定を保存しました。";
      setNotice("");
      setOperationResult({ kind: "success", title: "コイン購入設定を保存しました", message });
    } catch (e) {
      const message = e instanceof Error ? e.message : "設定を保存できませんでした。";
      setError(message);
      setOperationResult({ kind: "error", title: "コイン購入設定を保存できませんでした", message });
    } finally {
      setSaving(false);
    }
  }

  async function reconcileIncidentFinancially(incidentId: string) {
    const note = (incidentNotes[incidentId] ?? "").trim();

    if (!note) {
      setIncidentError("Stripe側で確認した内容を対応記録に入力してください。");
      return;
    }

    if (incidentSavingId) return;

    const confirmed = window.confirm(
      "Stripe DashboardでRefund／Disputeの最新状態と、対象注文・コイン台帳の照合を完了しましたか？この操作はコインの自動減算・返金を行わず、対象ユーザーの通常コイン利用holdを解除する処理です。"
    );

    if (!confirmed) return;

    setIncidentSavingId(incidentId);
    setIncidentError("");

    try {
      const response = await adminFetch(
        `/api/admin/stripe-incidents/${incidentId}/reconcile`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note, confirmedInStripe: true }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "金融holdの照合記録を保存できませんでした。");
      }

      setIncidentNotes((current) => ({ ...current, [incidentId]: "" }));
      await loadIncidents();
    } catch (e) {
      setIncidentError(e instanceof Error ? e.message : "金融holdの照合記録を保存できませんでした。");
    } finally {
      setIncidentSavingId("");
    }
  }

  function getWalletAction(
    incident: Incident,
    order: RelatedOrder | null
  ): WalletAction | null {
    if (!order) return null;

    const details = incident.details ?? {};

    if (incident.incident_type.startsWith("refund:")) {
      return "refund";
    }

    if (incident.incident_type.startsWith("charge_refunded:")) {
      return "refund";
    }

    if (incident.incident_type.startsWith("refund_reconciliation:")) {
      const refundId = details.stripe_object_id;

      if (
        detailsBoolean(details, "session_identity_mismatch") ||
        details.actual_payment_intent_id !== order.stripe_payment_intent_id ||
        typeof refundId !== "string" ||
        !refundId.startsWith("re_")
      ) {
        return null;
      }

      if (detailsBoolean(details, "purchase_generation_mismatch")) {
        return null;
      }

      return "refund";
    }

    if (
      incident.incident_type.startsWith("dispute:") ||
      incident.incident_type.startsWith("dispute_reconciliation:")
    ) {
      if (!order.stripe_dispute_id) return null;

      if (
        incident.incident_type.startsWith("dispute:") &&
        incident.incident_type !== `dispute:${order.stripe_dispute_id}`
      ) {
        return null;
      }

      if (
        incident.incident_type.startsWith("dispute_reconciliation:") &&
        (
          details.stripe_object_id !== order.stripe_dispute_id ||
          detailsBoolean(details, "session_identity_mismatch") ||
          detailsBoolean(details, "purchase_generation_mismatch") ||
          details.actual_payment_intent_id !== order.stripe_payment_intent_id
        )
      ) {
        return null;
      }

      if (
        order.stripe_dispute_status === "lost" &&
        order.stripe_dispute_funds_state === "funds_withdrawn"
      ) {
        return "dispute_lost";
      }

      if (
        order.stripe_dispute_status === "won" &&
        order.stripe_dispute_funds_state === "funds_reinstated"
      ) {
        return "dispute_won";
      }

      if (
        ["warning_closed", "prevented"].includes(String(order.stripe_dispute_status)) &&
        !order.stripe_dispute_funds_state
      ) {
        return "dispute_no_funds";
      }
    }

    return null;
  }

  function detailsBoolean(details: Record<string, unknown> | null, key: string): boolean {
    return details?.[key] === true || details?.[key] === "true";
  }

  async function loadWalletState(orderId: string) {
    const response = await adminFetch(
      `/api/admin/stripe-orders/${orderId}/reconcile-wallet`
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "返還・債務状況を取得できませんでした。");
    }

    setWalletStates((current) => ({
      ...current,
      [orderId]: data.wallet ?? null,
    }));

    return data.wallet as WalletState | null;
  }

  async function postWalletReconciliation(
    orderId: string,
    action: WalletAction,
    note: string
  ) {
    const response = await adminFetch(
      `/api/admin/stripe-orders/${orderId}/reconcile-wallet`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, note }),
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || "Stripeウォレット照合に失敗しました。");
    }

    return data.result as {
      debtRemaining?: number;
      unfulfilledPaidAmountJpy?: number;
      holdRemains?: boolean;
    };
  }

  async function reconcileStripeWallet(
    incidentId: string,
    orderId: string,
    action: WalletAction
  ) {
    const note = (incidentNotes[incidentId] ?? "").trim();

    if (!note) {
      setIncidentError("Stripe照合記録を入力してください。");
      return;
    }

    if (incidentSavingId) return;

    const incident = incidents.find((item) => item.id === incidentId);
    const isRefundOnly = action === "refund";
    const failedOrCanceledOnly =
      isRefundOnly &&
      incident &&
      ["failed", "canceled"].includes(String(incident.details?.object_status ?? ""));

    const confirmation =
      action === "dispute_no_funds"
        ? "Stripe APIからDisputeの最新状態とBalance Transactionsを再取得します。warning_closed/preventedかつ資金移動なしを確認し、Dispute自体のコイン回収は0として照合します。成功済みRefundがあればその分だけ別途反映します。続行しますか？"
        : failedOrCanceledOnly
          ? "Stripe APIからPaymentIntent・全Refund・Disputeの最新状態を再取得します。Refundが失敗・取消のままであればコイン減算は0コインとなり、照合記録のみ更新します。Stripe側の状態を確認して続行しますか？"
          : "Stripe APIからPaymentIntent・全Refund・Disputeの最新状態を取得し、成功済み返金等に応じたコイン回収・債務計上を実行します。続行しますか？";

    if (!window.confirm(confirmation)) return;

    setIncidentSavingId(orderId);
    setIncidentError("");
    setNotice("");

    try {
      const result = await postWalletReconciliation(orderId, action, note);
      await loadWalletState(orderId);

      const message = `Stripeウォレット照合が完了しました。未精算債務：${Number(result.debtRemaining ?? 0).toLocaleString("ja-JP")}コイン。未付与決済残額：${Number(result.unfulfilledPaidAmountJpy ?? 0).toLocaleString("ja-JP")}円。金融hold：${result.holdRemains ? "継続" : "解除可能"}`;
      setNotice("");
      setOperationResult({ kind: "success", title: "Stripeウォレット照合が完了しました", message });

      await loadIncidents();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Stripeウォレット照合に失敗しました。";
      setIncidentError(message);
      setOperationResult({ kind: "error", title: "Stripeウォレット照合に失敗しました", message });
    } finally {
      setIncidentSavingId("");
    }
  }

  async function settleStripeWalletDebt(
    incidentId: string,
    orderId: string,
    action: WalletAction
  ) {
    const amount = Number(debtAmounts[orderId]);
    const note = (debtNotes[orderId] ?? "").trim();
    const auditNote = `${note} [incident:${incidentId}]`.slice(0, 2000);
    const reference = (debtReferences[orderId] ?? "").trim();

    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !note ||
      !/^[A-Za-z0-9:_-]{8,128}$/.test(reference)
    ) {
      setIncidentError("外部精算コイン数・一意の精算参照番号・証憑を含む管理者メモを入力してください。");
      return;
    }

    if (incidentSavingId) return;

    if (
      !window.confirm(
        `${amount.toLocaleString("ja-JP")}コイン相当の外部精算を確認したものとして記録します。証憑を確認済みですか？この操作だけではholdは解除されません。`
      )
    ) {
      return;
    }

    setIncidentSavingId(orderId);
    setIncidentError("");
    setNotice("");

    try {
      const response = await adminFetch(
        `/api/admin/stripe-orders/${orderId}/settle-debt`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paidCoinAmount: amount,
            confirmedExternalSettlement: true,
            note: auditNote,
            idempotencyKey: reference,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "債務精算を記録できませんでした。");
      }

      const result = await postWalletReconciliation(
        orderId,
        action,
        `${auditNote}（外部債務精算後のStripe最新状態再照合）`.slice(0, 2000)
      );

      await loadWalletState(orderId);

      setDebtAmounts((current) => ({ ...current, [orderId]: "" }));
      setDebtNotes((current) => ({ ...current, [orderId]: "" }));
      setDebtReferences((current) => ({ ...current, [orderId]: "" }));

      const message = `債務精算を記録し、Stripe最新状態を再照合しました。残債務：${Number(result.debtRemaining ?? 0).toLocaleString("ja-JP")}コイン。未付与決済残額：${Number(result.unfulfilledPaidAmountJpy ?? 0).toLocaleString("ja-JP")}円。金融hold：${result.holdRemains ? "継続" : "解除"}`;
      setNotice("");
      setOperationResult({ kind: "success", title: "債務精算とStripe再照合が完了しました", message });

      await loadIncidents();
    } catch (e) {
      await loadWalletState(orderId).catch(() => undefined);
      const message = e instanceof Error ? e.message : "債務精算に失敗しました。";
      setIncidentError(message);
      setOperationResult({ kind: "error", title: "債務精算に失敗しました", message });
    } finally {
      setIncidentSavingId("");
    }
  }

  async function releasePaidReviewOrder(incidentId: string, orderId: string) {
    const note = (incidentNotes[incidentId] ?? "").trim();

    if (!note) {
      setIncidentError("paid_review再処理の確認記録を入力してください。");
      return;
    }

    if (incidentSavingId) return;

    const confirmed = window.confirm(
      "Stripe APIでCheckout Session・PaymentIntent・Charge・Refund・Disputeを再照合し、返金・紛争がないことを確認してpaid_review注文へコインを一度だけ付与します。実行しますか？"
    );

    if (!confirmed) return;

    setIncidentSavingId(orderId);
    setIncidentError("");

    try {
      const response = await adminFetch(
        `/api/admin/stripe-incidents/orders/${orderId}/release-paid-review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "paid_review注文を再処理できませんでした。");
      }

      setIncidentNotes((current) => ({ ...current, [incidentId]: "" }));
      setOperationResult({ kind: "success", title: "決済要確認注文を再処理しました", message: "Stripeの再照合を行い、対象注文のコイン付与処理を実行しました。" });
      await loadIncidents();
    } catch (e) {
      const message = e instanceof Error ? e.message : "paid_review注文を再処理できませんでした。";
      setIncidentError(message);
      setOperationResult({ kind: "error", title: "決済要確認注文を再処理できませんでした", message });
    } finally {
      setIncidentSavingId("");
    }
  }

  async function updateIncident(
    incidentId: string,
    actionType: IncidentActionType
  ) {
    const note = (incidentNotes[incidentId] ?? "").trim();

    if (!note) {
      setIncidentError("対応記録を入力してください。");
      return;
    }

    if (incidentSavingId) return;

    setIncidentSavingId(incidentId);
    setIncidentError("");

    try {
      const response = await adminFetch(
        `/api/admin/stripe-incidents/${incidentId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actionType, note }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "対応記録を保存できませんでした。");
      }

      setIncidentNotes((current) => ({ ...current, [incidentId]: "" }));
      setOperationResult({ kind: "success", title: "決済事故の対応記録を保存しました", message: "対応状況と管理者メモを保存しました。" });
      await loadIncidents();
    } catch (e) {
      const message = e instanceof Error ? e.message : "対応記録を保存できませんでした。";
      setIncidentError(message);
      setOperationResult({ kind: "error", title: "決済事故の対応記録を保存できませんでした", message });
    } finally {
      setIncidentSavingId("");
    }
  }

  return (
    <div className="space-y-5">
      <OperationResultModal open={operationResult !== null} kind={operationResult?.kind ?? "success"} title={operationResult?.title ?? ""} message={operationResult?.message ?? ""} onClose={() => setOperationResult(null)} />
      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold">Stripeコイン購入設定</h2>
        <p className="mt-2 text-sm leading-6 text-gray-600">
          今回の限定公開で有効化できるStripe機能はアプリ内コイン購入のみです。Connect・サービス決済・送金はサーバー側で無効化されます。
        </p>

        <p
          className={`mt-3 rounded-xl p-3 text-sm ${
            configured
              ? "bg-green-50 text-green-800"
              : "bg-amber-50 text-amber-800"
          }`}
        >
          Stripe APIキー／Webhook設定：
          {configured ? "環境変数を検出" : "未設定または不足"}
        </p>

        {error && (
          <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}

        {notice && (
          <p role="status" className="mt-3 rounded-xl bg-green-50 p-3 text-sm text-green-800">
            {notice}
          </p>
        )}

        {loading ? (
          <p className="mt-5">読み込み中…</p>
        ) : (
          <>
            <label className="mt-4 flex items-center justify-between gap-4 py-4">
              <span>
                <span className="block font-bold">コイン購入</span>
                <span className="mt-1 block text-xs text-gray-500">
                  演奏者・施設がStripeでアプリ内コインを購入
                </span>
              </span>
              <input
                type="checkbox"
                checked={enabled}
                disabled={saving || (!configured && !enabled)}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-5 w-5 shrink-0"
              />
            </label>

            <label className="mt-3 block">
              <span className="block text-sm font-bold">
                ユーザーごとの月間コイン購入上限（円）
              </span>
              <input
                type="number"
                min="1"
                max="10000000"
                step="1"
                value={monthlyLimit}
                onChange={(event) => setMonthlyLimit(event.target.value)}
                className="mt-2 w-full rounded-xl border p-3"
              />
              <span className="mt-1 block text-xs text-gray-500">
                暦月（日本時間・毎月1日〜末日）。初期値は5,000円。1〜10,000,000円の整数で設定できます。
              </span>
            </label>

            <div className="flex gap-3 pt-3">
              <button
                onClick={() => void save()}
                disabled={
                  saving ||
                  !Number.isSafeInteger(Number(monthlyLimit)) ||
                  Number(monthlyLimit) < 1 ||
                  Number(monthlyLimit) > 10000000
                }
                className="flex-1 rounded-xl bg-black p-3 font-bold text-white disabled:opacity-50"
              >
                {saving ? "保存中…" : "設定を保存"}
              </button>

              <button
                onClick={() => void load()}
                disabled={loading || saving}
                className="rounded-xl border px-4 font-bold"
              >
                再読み込み
              </button>
            </div>
          </>
        )}

        <p className="mt-4 text-xs leading-5 text-gray-500">
          本番利用は法的確認・Stripeテスト・DB整合性確認が完了してから有効化してください。
        </p>
      </section>
      <AdminCoinRefundLiabilitiesPanel token={token} />
      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">Stripe返金・紛争・要確認一覧</h2>
            <p className="mt-1 text-xs leading-5 text-gray-500">
              Webhookで記録した決済事故を確認します。コイン残高の自動減算・自動返金は行いません。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadIncidents()}
            disabled={incidentLoading}
            className="rounded-xl border px-3 py-2 text-sm font-bold"
          >
            再読み込み
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {(Object.keys(STATUS_LABELS) as IncidentFilter[]).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => {
                setIncidentPage(1);
                setIncidentFilter(status);
              }}
              aria-pressed={incidentFilter === status}
              className={`rounded-full px-3 py-2 text-xs font-bold ${
                incidentFilter === status
                  ? "bg-black text-white"
                  : "bg-gray-100 text-gray-700"
              }`}
            >
              {STATUS_LABELS[status]}
            </button>
          ))}
        </div>

        {incidentError && (
          <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {incidentError}
          </p>
        )}

        {incidentLoading ? (
          <p className="mt-5 text-sm text-gray-500">決済事故を読み込み中…</p>
        ) : incidents.length === 0 ? (
          <p className="mt-5 rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
            該当する決済事故はありません。
          </p>
        ) : (
          <div className="mt-4 space-y-4">
            {incidents.map((incident) => {
              const order = getOrder(incident.payment_orders);
              const details = incident.details ?? {};
              const actions = incident.stripe_payment_incident_actions ?? [];
              const walletAction = getWalletAction(incident, order);

              const failedRefundIncident =
                (
                  incident.incident_type.startsWith("refund:") ||
                  (
                    incident.incident_type.startsWith("refund_reconciliation:") &&
                    typeof details.stripe_object_id === "string" &&
                    details.stripe_object_id.startsWith("re_") &&
                    details.session_identity_mismatch === false
                  )
                ) &&
                ["failed", "canceled"].includes(String(details.object_status ?? ""));

              const walletState = order ? walletStates[order.id] : null;

              return (
                <article key={incident.id} className="rounded-xl border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-bold">
                        {getIncidentLabel(incident.incident_type)}
                      </p>
                      <p className="mt-1 text-xs text-gray-500">
                        {formatDate(incident.created_at)}
                      </p>
                    </div>
                    <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-bold">
                      {STATUS_LABELS[incident.resolution_status]}
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-xs text-gray-500">対象注文</dt>
                      <dd className="break-all">{incident.payment_order_id}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">購入金額</dt>
                      <dd>{incident.amount_jpy.toLocaleString("ja-JP")}円</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">注文状態</dt>
                      <dd>{order?.status ?? "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">購入コイン</dt>
                      <dd>
                        {order
                          ? `${order.coin_amount.toLocaleString("ja-JP")}コイン`
                          : "注文情報なし"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">金融照合</dt>
                      <dd>
                        {incident.financial_status === "reconciled"
                          ? "照合済み"
                          : "未照合・コイン利用停止中"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">累計返金額</dt>
                      <dd>
                        {order
                          ? `${Number(order.stripe_refund_amount_jpy ?? 0).toLocaleString("ja-JP")}円`
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">Dispute状態</dt>
                      <dd>
                        {order?.stripe_dispute_status
                          ? `${order.stripe_dispute_status} / ${order.stripe_dispute_funds_state ?? "資金移動状態未確認"}`
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">購入者ID</dt>
                      <dd className="break-all">{order?.payer_user_id ?? "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">Stripeイベント</dt>
                      <dd>{String(details.stripe_event_type ?? "—")}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">Stripe実際の金額</dt>
                      <dd>
                        {typeof details.actual_amount === "number"
                          ? `${details.actual_amount.toLocaleString("ja-JP")} ${String(details.actual_currency ?? incident.currency).toUpperCase()}`
                          : "—"}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-xs text-gray-500">理由</dt>
                      <dd>
                        {String(details.reason ?? details.account_status_at_fulfillment ?? "—")}
                      </dd>
                    </div>
                  </dl>

                  {order && isRefundDisputeIncident(incident.incident_type) && (
                    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong className="text-sm">コイン返還・債務照合</strong>
                        <button
                          type="button"
                          onClick={() =>
                            void loadWalletState(order.id).catch((e) =>
                              setIncidentError(
                                e instanceof Error
                                  ? e.message
                                  : "債務状況を取得できませんでした。"
                              )
                            )
                          }
                          className="rounded-lg border bg-white px-3 py-2 text-xs font-bold"
                        >
                          債務状況を確認
                        </button>
                      </div>

                      {walletState && (
                        <>
                          <p className="mt-2 text-xs">
                            返還対象：
                            {walletState.target_coin_amount.toLocaleString("ja-JP")}コイン ·
                            回収済み：
                            {walletState.reversed_coin_amount.toLocaleString("ja-JP")}コイン ·
                            未精算債務：
                            {walletState.debt_remaining.toLocaleString("ja-JP")}コイン
                          </p>

                          {walletState.unfulfilled_paid_amount_jpy > 0 && (
                            <p className="mt-1 text-xs font-bold text-amber-900">
                              未付与の決済残額：
                              {walletState.unfulfilled_paid_amount_jpy.toLocaleString("ja-JP")}円。
                              残額の返金または個別の履行が完了するまで金融holdを維持します。
                            </p>
                          )}
                        </>
                      )}

                      {walletAction ? (
                        <button
                          type="button"
                          onClick={() =>
                            void reconcileStripeWallet(incident.id, order.id, walletAction)
                          }
                          disabled={incidentSavingId === order.id}
                          className="mt-2 rounded-lg border bg-white px-3 py-2 text-xs font-bold disabled:opacity-50"
                        >
                          {incidentSavingId === order.id
                            ? "照合中…"
                            : "Stripe最新状態を再照合・返還額を調整"}
                        </button>
                      ) : failedRefundIncident ? (
                        <p className="mt-2 text-xs text-gray-700">
                          失敗・取消Refundは返金成立ではないため、コイン回収は行いません。Stripe Dashboardで最終状態を確認し、下の照合操作を行ってください。
                        </p>
                      ) : (
                        <p className="mt-2 text-xs text-gray-700">
                          Disputeが審査中、または資金移動状態が未確認です。Stripeの確定状態が確認できるまでコイン回収・hold解除は行いません。
                        </p>
                      )}

                      {walletState && walletState.debt_remaining > 0 && walletAction && (
                        <div className="mt-3 border-t border-amber-200 pt-3">
                          <label className="block text-xs font-bold">
                            外部精算コイン数
                            <input
                              type="number"
                              min="1"
                              max={walletState.debt_remaining}
                              step="1"
                              value={debtAmounts[order.id] ?? ""}
                              onChange={(e) =>
                                setDebtAmounts((current) => ({
                                  ...current,
                                  [order.id]: e.target.value,
                                }))
                              }
                              className="mt-1 w-full rounded-lg border bg-white p-2 text-sm font-normal"
                            />
                          </label>

                          <label className="mt-2 block text-xs font-bold">
                            一意の外部精算参照番号
                            <input
                              value={debtReferences[order.id] ?? ""}
                              onChange={(e) =>
                                setDebtReferences((current) => ({
                                  ...current,
                                  [order.id]: e.target.value,
                                }))
                              }
                              maxLength={128}
                              className="mt-1 w-full rounded-lg border bg-white p-2 text-sm font-normal"
                              placeholder="銀行振込番号・決済参照番号など（8〜128文字）"
                            />
                          </label>

                          <label className="mt-2 block text-xs font-bold">
                            精算証憑・根拠メモ
                            <textarea
                              rows={2}
                              maxLength={2000}
                              value={debtNotes[order.id] ?? ""}
                              onChange={(e) =>
                                setDebtNotes((current) => ({
                                  ...current,
                                  [order.id]: e.target.value,
                                }))
                              }
                              className="mt-1 w-full rounded-lg border bg-white p-2 text-sm font-normal"
                              placeholder="確認者、確認日時、証憑保管先など"
                            />
                          </label>

                          <button
                            type="button"
                            onClick={() =>
                              void settleStripeWalletDebt(incident.id, order.id, walletAction)
                            }
                            disabled={incidentSavingId === order.id}
                            className="mt-2 rounded-lg border bg-white px-3 py-2 text-xs font-bold disabled:opacity-50"
                          >
                            {incidentSavingId === order.id
                              ? "精算中…"
                              : "外部精算を記録して再照合"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {actions.length > 0 && (
                    <div className="mt-3 rounded-lg bg-gray-50 p-3">
                      <p className="text-xs font-bold text-gray-600">対応履歴</p>
                      <ul className="mt-2 space-y-2">
                        {actions.map((action) => (
                          <li key={action.id} className="text-xs">
                            <span className="font-bold">
                              {STATUS_LABELS[action.action_type]}
                            </span>
                            {" · "}
                            {formatDate(action.created_at)}
                            <p className="mt-1 whitespace-pre-wrap text-gray-600">
                              {action.note}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <label className="mt-4 block text-xs font-bold">
                    対応記録（必須）
                    <textarea
                      value={incidentNotes[incident.id] ?? ""}
                      onChange={(e) =>
                        setIncidentNotes((current) => ({
                          ...current,
                          [incident.id]: e.target.value,
                        }))
                      }
                      maxLength={2000}
                      rows={2}
                      className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
                      placeholder="確認内容・Stripe側の処理・コイン残高の扱いなど"
                    />
                  </label>

                  <div className="mt-3 flex flex-wrap gap-2">
                    {(Object.keys(ACTION_LABELS) as IncidentActionType[]).map((action) => (
                      <button
                        key={action}
                        type="button"
                        onClick={() => void updateIncident(incident.id, action)}
                        disabled={incidentSavingId === incident.id}
                        className="rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-50"
                      >
                        {incidentSavingId === incident.id
                          ? "保存中…"
                          : ACTION_LABELS[action]}
                      </button>
                    ))}

                    {incident.financial_status !== "reconciled" &&
                      (
                        failedRefundIncident ? (
                          <button
                            type="button"
                            onClick={() => void reconcileIncidentFinancially(incident.id)}
                            disabled={incidentSavingId === incident.id}
                            className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 disabled:opacity-50"
                          >
                            失敗・取消RefundのStripe状態を確認して照合
                          </button>
                        ) : isRefundDisputeIncident(incident.incident_type) ? (
                          <span className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                            Stripe API照合・債務精算後に専用処理でhold解除
                          </span>
                        ) : incident.incident_type.startsWith("checkout_reconciliation:") &&
                          details.session_identity_mismatch === true ? (
                          <span className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
                            Session／PaymentIntent不一致：個別手動対応が必要
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void reconcileIncidentFinancially(incident.id)}
                            disabled={incidentSavingId === incident.id}
                            className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 disabled:opacity-50"
                          >
                            Stripe照合後に金融holdを解除
                          </button>
                        )
                      )}

                    {order?.status === "paid_review" &&
                      incident.financial_status === "reconciled" &&
                      (!isRefundDisputeIncident(incident.incident_type) ||
                        failedRefundIncident) &&
                      !(
                        incident.incident_type.startsWith("checkout_reconciliation:") &&
                        details.session_identity_mismatch === true
                      ) && (
                        <button
                          type="button"
                          onClick={() => void releasePaidReviewOrder(incident.id, order.id)}
                          disabled={incidentSavingId === order.id}
                          className="rounded-lg border border-blue-400 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-900 disabled:opacity-50"
                        >
                          Stripe再照合後にpaid_reviewを再処理
                        </button>
                      )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
          <span className="text-gray-500">
            全{incidentTotal.toLocaleString("ja-JP")}件 · {incidentPage}ページ
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setIncidentPage((page) => Math.max(1, page - 1))}
              disabled={incidentLoading || incidentPage <= 1}
              className="rounded-lg border px-3 py-2 disabled:opacity-40"
            >
              前へ
            </button>
            <button
              type="button"
              onClick={() => setIncidentPage((page) => page + 1)}
              disabled={incidentLoading || !incidentHasMore}
              className="rounded-lg border px-3 py-2 disabled:opacity-40"
            >
              次へ
            </button>
          </div>
        </div>

        <p className="mt-4 text-xs leading-5 text-gray-500">
          「対応済み」「対象外」は管理記録のみで、金融holdは解除しません。返金・チャージバック案件はStripe APIの最新状態とコイン台帳を照合し、コイン債務・未付与決済残額がゼロであることを確認した場合のみ専用処理で解除します。新しい決済事故が発生するとholdは再度有効になります。
        </p>
        <p className="mt-2 text-xs leading-5 text-gray-500">
          charge_refundedの集計行には個別Refundの合計が含まれるため、個別Refund行と二重に合算しないでください。
        </p>
      </section>

      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">
              Checkout Session未保存のpending注文
            </h2>
            <p className="mt-1 text-xs text-gray-500">
              Stripe Checkout Session IDが保存されていないpending注文を一覧表示します。読み取り専用照合ではStripe上のSessionを検索します。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadStaleOrders()}
            disabled={staleOrdersLoading}
            className="rounded-xl border px-3 py-2 text-sm font-bold"
          >
            再読み込み
          </button>
        </div>

        {staleOrdersError && (
          <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {staleOrdersError}
          </p>
        )}

        {staleOrdersLoading ? (
          <p className="mt-4 text-sm text-gray-500">読み込み中…</p>
        ) : staleOrders.length === 0 ? (
          <p className="mt-4 rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
            該当する長期pending注文はありません。
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {staleOrders.map((order) => (
              <article key={order.id} className="rounded-xl border p-3">
                <p className="break-all text-xs text-gray-500">{order.id}</p>
                <p className="mt-1 text-sm font-bold">
                  {order.coin_amount.toLocaleString("ja-JP")}コイン /{" "}
                  {order.amount_jpy.toLocaleString("ja-JP")}円
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  作成：{formatDate(order.created_at)} · 購入者：{order.payer_user_id}
                </p>

                <label className="mt-3 block text-xs font-bold">
                  照合記録（必須）
                  <textarea
                    value={incidentNotes[order.id] ?? ""}
                    onChange={(e) =>
                      setIncidentNotes((current) => ({
                        ...current,
                        [order.id]: e.target.value,
                      }))
                    }
                    maxLength={2000}
                    rows={2}
                    className="mt-1 w-full rounded-lg border p-2 text-sm font-normal"
                    placeholder="Stripe上で検索した期間・確認結果など"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => void lookupStripeSessionsReadOnly(order.id)}
                  disabled={readOnlyLookupLoadingId === order.id}
                  className="mt-3 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-800 disabled:opacity-50"
                >
                  {readOnlyLookupLoadingId === order.id
                    ? "読み取り専用照合中…"
                    : "読み取り専用Stripe照合"}
                </button>

                {readOnlyLookupError && readOnlyLookupLoadingId === "" && (
                  <p role="alert" className="mt-2 text-xs text-red-700">
                    {readOnlyLookupError}
                  </p>
                )}

                {readOnlyLookupResults[order.id] && (
                  <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs">
                    <p className="font-bold text-blue-900">
                      読み取り専用照合結果
                    </p>
                    <p className="mt-1">
                      検索完了：
                      {readOnlyLookupResults[order.id].completeSearch
                        ? "全件検索済み"
                        : "未完了"}
                    </p>
                    <p>
                      該当Session：
                      {readOnlyLookupResults[order.id].matchCount}件
                    </p>
                    <p className="mt-1">
                      {readOnlyLookupResults[order.id].message}
                    </p>

                    {readOnlyLookupResults[order.id].sessions.map((session) => (
                      <div key={session.id} className="mt-2 border-t border-blue-200 pt-2">
                        <p className="break-all font-bold">{session.id}</p>
                        <p>
                          status：{session.status ?? "不明"} /
                          payment_status：{session.payment_status ?? "不明"}
                        </p>
                        <p>
                          金額：
                          {session.amount_total == null
                            ? "不明"
                            : `${session.amount_total.toLocaleString("ja-JP")} ${(
                                session.currency ?? ""
                              ).toUpperCase()}`}
                        </p>
                        <p>作成日時：{session.created == null ? "不明" : formatDate(new Date(session.created * 1000).toISOString())}</p>
                        <p>
                          期限：
                          {session.expires_at == null
                            ? "不明"
                            : formatDate(new Date(session.expires_at * 1000).toISOString())}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void reconcileStaleOrder(order.id)}
                  disabled={incidentSavingId === order.id}
                  className="mt-2 rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-50"
                >
                  {incidentSavingId === order.id ? "照合中…" : "Stripe Sessionを照合"}
                </button>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">Webhook失敗・無視イベント</h2>
            <p className="mt-1 text-xs text-gray-500">
              決済イベントの取りこぼしや、対象外として処理した理由を確認します。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadWebhookEvents()}
            disabled={webhookLoading}
            className="rounded-xl border px-3 py-2 text-sm font-bold"
          >
            再読み込み
          </button>
        </div>

        {webhookError && (
          <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {webhookError}
          </p>
        )}

        {webhookLoading ? (
          <p className="mt-4 text-sm text-gray-500">読み込み中…</p>
        ) : webhookEvents.length === 0 ? (
          <p className="mt-4 rounded-xl bg-gray-50 p-4 text-sm text-gray-500">
            失敗・無視イベントはありません。
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {webhookEvents.map((event) => (
              <article key={event.id} className="rounded-xl border p-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong>{event.event_type}</strong>
                  <span
                    className={
                      event.processing_status === "failed"
                        ? "font-bold text-red-700"
                        : "font-bold text-gray-600"
                    }
                  >
                    {event.processing_status === "failed"
                      ? "失敗・再試行対象"
                      : "無視"}
                  </span>
                </div>

                <p className="mt-1 break-all text-xs text-gray-500">
                  {event.stripe_event_id}
                </p>

                <dl className="mt-2 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-gray-500">モード</dt>
                    <dd>
                      {event.livemode === null
                        ? "旧イベント・不明"
                        : event.livemode
                          ? "Live"
                          : "Test"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">試行回数</dt>
                    <dd>{event.attempt_count}</dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">注文ID</dt>
                    <dd className="break-all">{event.payment_order_id ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">決済種別</dt>
                    <dd>{event.payment_type ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">API Version</dt>
                    <dd>{event.api_version ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">理由コード</dt>
                    <dd>{event.ignored_reason_code ?? "—"}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-gray-500">エラー</dt>
                    <dd className="break-words">{event.error_message ?? "—"}</dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
