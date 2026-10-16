import React from "react";

const fallbackArray = (value) => (Array.isArray(value) ? value : []);

// ── Rediseño "Promos y fidelidad" ────────────────────────────────────────────
// Antes esta vista mezclaba tres conceptos: "programas" (que vivían solo en el
// navegador y no llegaban al backend), "beneficios de programa" y "descuentos
// independientes" — resultaba confuso y los descuentos no se ligaban a ningún
// cliente real. Este rediseño se apoya en lo que SÍ funciona de punta a punta:
//   • sale_promotions  → se guardan en el backend y las aplica PromotionEngine.
//   • customers.is_loyalty → marca al cliente como "frecuente".
// Con eso, el modelo mental queda en DOS ideas claras:
//   1. DESCUENTOS: qué se descuenta, para quién y cómo se aplica.
//   2. CLIENTES FRECUENTES: a quién alcanzan los descuentos "solo frecuentes".
// En el POS, al elegir un cliente frecuente los descuentos marcados como "solo
// clientes frecuentes" se aplican automáticamente.

export function SalesPromotionsView({
  promoForm,
  setPromoForm,
  createPromo,
  updatePromo,
  deletePromo,
  promoFormFromRecord,
  data,
  money = (v) => `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
  asArray = fallbackArray,
  apiFetch,
  toast = () => {},
  Button,
  Field,
  DataTable,
  Badge,
  Modal,
}) {
  const [tab, setTab] = React.useState("discounts");
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editId, setEditId] = React.useState(null);
  const [confirm, setConfirm] = React.useState(null);
  const [search, setSearch] = React.useState("");

  // Ver qué productos cubre una promoción (scope=product): mapea los ids a nombres.
  const [productsModal, setProductsModal] = React.useState(null);
  const [prodIndex, setProdIndex] = React.useState(null); // { [id]: nombre }
  const [prodLoading, setProdLoading] = React.useState(false);
  const ensureProducts = React.useCallback(async () => {
    if (prodIndex || !apiFetch) return;
    setProdLoading(true);
    try {
      const rows = await apiFetch("/products?with_lots_stock=1");
      const m = {};
      asArray(rows).forEach((p) => { if (p && p.id != null) m[Number(p.id)] = p.name || p.nombre || `#${p.id}`; });
      setProdIndex(m);
    } catch { setProdIndex({}); }
    finally { setProdLoading(false); }
  }, [apiFetch, prodIndex, asArray]);
  const promoProductIds = (r) => {
    let ids = r?.product_ids;
    if (!Array.isArray(ids)) { try { ids = JSON.parse(r?.product_ids_json || "[]"); } catch { ids = []; } }
    return Array.isArray(ids) ? ids.map(Number).filter((x) => x > 0) : [];
  };
  const openProducts = (r) => { setProductsModal(r); ensureProducts(); };

  const promotions = asArray(data?.promotions);

  const setField = (key, value) =>
    setPromoForm((f) => ({ ...f, [key]: value }));

  // Beneficios: % / monto fijo (histórico) + combos de tienda que el
  // PromotionEngine ya soporta: 2x1-NxM (buy_x_pay_y) y precio de paquete
  // (bundle_price) — antes solo editables por API.
  const rewardType = ["fixed_total", "buy_x_pay_y", "bundle_price"].includes(promoForm?.reward_type)
    ? promoForm.reward_type
    : "percent";
  const isFixed = rewardType === "fixed_total";
  const isNxM = rewardType === "buy_x_pay_y";
  const isBundle = rewardType === "bundle_price";

  const rewardLabel = (r) =>
    r?.reward_type === "buy_x_pay_y"
      ? `${r?.buy_qty || 2}x${r?.pay_qty || 1}`
      : r?.reward_type === "bundle_price"
      ? `${r?.buy_qty || 2} x ${money(r?.bundle_price || 0)}`
      : r?.reward_type === "fixed_total"
      ? money(r?.discount_amount || 0)
      : `${Number(r?.discount_percent || 0)}% dcto.`;

  const applyModeLabel = (mode) =>
    mode === "coupon"
      ? "Cupón"
      : mode === "manual"
        ? "Manual"
        : "Automático";

  const audienceLabel = (r) =>
    r?.requires_loyalty ? "Solo frecuentes" : "Todos";

  const matchesSearch = (r) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return `${r?.code || ""} ${r?.name || ""} ${r?.description || ""}`
      .toLowerCase()
      .includes(q);
  };
  const visiblePromos = promotions.filter(matchesSearch);

  const activeCount = promotions.filter((p) => p?.status !== "inactivo").length;
  const autoCount = promotions.filter(
    (p) => (p?.apply_mode || "auto") === "auto" && p?.status !== "inactivo",
  ).length;
  const loyaltyCount = promotions.filter((p) => p?.requires_loyalty).length;

  // ── Crear / editar descuento ───────────────────────────────────────────────
  const openCreate = () => {
    setEditId(null);
    const base = promoFormFromRecord ? promoFormFromRecord({}) : {};
    setPromoForm({
      ...base,
      code: `DESC-${Math.floor(1000 + Math.random() * 9000)}`,
      name: "",
      reward_type: "percent",
      discount_percent: 10,
      discount_amount: 0,
      requires_loyalty: false,
      apply_mode: "auto",
      min_amount: 0,
      stackable: false,
      status: "activo",
    });
    setModalOpen(true);
  };

  const openEdit = (row) => {
    setEditId(row?.id || null);
    if (promoFormFromRecord) setPromoForm(promoFormFromRecord(row));
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditId(null);
  };

  const saveDiscount = async () => {
    if (!String(promoForm?.name || "").trim()) {
      toast("Ponle un nombre al descuento.", "warning");
      return;
    }
    if (!String(promoForm?.code || "").trim()) {
      toast("El descuento necesita un código.", "warning");
      return;
    }
    if (isFixed && Number(promoForm?.discount_amount || 0) <= 0) {
      toast("Indica el monto fijo a descontar.", "warning");
      return;
    }
    if (!isFixed && Number(promoForm?.discount_percent || 0) <= 0) {
      toast("Indica el porcentaje de descuento.", "warning");
      return;
    }
    const ok = editId
      ? await updatePromo(editId)
      : await createPromo({ status: "activo" });
    if (ok !== false) closeModal();
  };

  const toggleActive = (row) => {
    const next = row?.status === "inactivo" ? "activo" : "inactivo";
    const override = promoFormFromRecord
      ? { ...promoFormFromRecord(row), status: next }
      : { status: next };
    updatePromo(
      row.id,
      override,
      next === "activo" ? "Descuento activado" : "Descuento desactivado",
    );
  };

  const askDelete = (row) =>
    setConfirm({
      title: "Eliminar descuento",
      body: `Se eliminará "${row.name || row.code}". Esta acción no se puede deshacer.`,
      onOk: () => {
        deletePromo?.(row.id, "Descuento eliminado");
        setConfirm(null);
      },
    });

  const discountColumns = [
    {
      key: "name",
      label: "Descuento",
      render: (r) => (
        <>
          <strong>{r.name || r.code}</strong>
          <small>Código: {r.code}</small>
        </>
      ),
    },
    {
      key: "reward",
      label: "Beneficio",
      render: (r) => <strong style={{ color: "var(--primary)" }}>{rewardLabel(r)}</strong>,
    },
    {
      key: "audience",
      label: "Para quién",
      render: (r) => (
        <Badge type={r.requires_loyalty ? "warning" : "neutral"}>
          {audienceLabel(r)}
        </Badge>
      ),
    },
    {
      key: "apply_mode",
      label: "Cómo se aplica",
      render: (r) => applyModeLabel(r.apply_mode),
    },
    {
      key: "min_amount",
      label: "Compra mínima",
      render: (r) =>
        Number(r.min_amount || 0) > 0 ? money(r.min_amount) : "—",
    },
    {
      key: "valid_until",
      label: "Vence",
      render: (r) => r.valid_until || "Sin fin",
    },
    {
      key: "status",
      label: "Estado",
      render: (r) => (
        <Badge type={r.status === "inactivo" ? "neutral" : "success"}>
          {r.status === "inactivo" ? "Inactivo" : "Activo"}
        </Badge>
      ),
    },
    {
      key: "actions",
      label: "",
      render: (r) => (
        <div className="row-actions compact-row-actions" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <Button size="sm" onClick={(e) => { e.stopPropagation(); openProducts(r); }}>
            🔎 Productos
          </Button>
          <Button size="sm" onClick={(e) => { e.stopPropagation(); openEdit(r); }}>
            Editar
          </Button>
          <Button size="sm" onClick={(e) => { e.stopPropagation(); toggleActive(r); }}>
            {r.status === "inactivo" ? "Activar" : "Pausar"}
          </Button>
          <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); askDelete(r); }}>
            Eliminar
          </Button>
        </div>
      ),
    },
  ];

  // ── Clientes frecuentes (autocontenido vía API) ────────────────────────────
  const [customers, setCustomers] = React.useState([]);
  const [custLoading, setCustLoading] = React.useState(false);
  const [custSearch, setCustSearch] = React.useState("");
  const [custSavingId, setCustSavingId] = React.useState(null);

  const loadCustomers = React.useCallback(async () => {
    if (!apiFetch) return;
    setCustLoading(true);
    try {
      const q = custSearch.trim()
        ? `?limit=200&search=${encodeURIComponent(custSearch.trim())}`
        : "?limit=200";
      const rows = await apiFetch(`/customers${q}`);
      setCustomers(Array.isArray(rows) ? rows : []);
    } catch (e) {
      toast(`No se pudieron cargar los clientes: ${e.message}`, "warning");
    } finally {
      setCustLoading(false);
    }
  }, [apiFetch, custSearch, toast]);

  React.useEffect(() => {
    if (tab === "customers") loadCustomers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const toggleCustomerLoyalty = async (c) => {
    if (!apiFetch) return;
    setCustSavingId(c.id);
    try {
      const updated = await apiFetch(`/customers/${c.id}/loyalty`, {
        method: "POST",
        body: JSON.stringify({ is_loyalty: !c.is_loyalty }),
      });
      setCustomers((prev) =>
        prev.map((x) => (x.id === c.id ? { ...x, is_loyalty: !!updated.is_loyalty } : x)),
      );
      toast(
        updated.is_loyalty
          ? `${c.customer_name} ahora es cliente frecuente ✓`
          : `${c.customer_name} ya no es cliente frecuente`,
        updated.is_loyalty ? "success" : "info",
      );
    } catch (e) {
      toast(`No se pudo actualizar: ${e.message}`, "danger");
    } finally {
      setCustSavingId(null);
    }
  };

  const loyaltyCustomers = customers.filter((c) => c.is_loyalty).length;

  return (
    <div className="loyalty2-page" style={{ display: "grid", gap: 16 }}>
      {/* Encabezado */}
      <section className="panel" style={{ padding: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div style={{ minWidth: 0 }}>
            <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--primary)" }}>Promos y fidelidad</span>
            <h2 style={{ margin: "4px 0 6px" }}>Descuentos y clientes frecuentes</h2>
            <p className="muted" style={{ margin: 0, maxWidth: 620 }}>
              Crea descuentos y decide <strong>para quién</strong> son (todos o solo clientes frecuentes) y <strong>cómo se aplican</strong> (automático, con cupón o manual). En el punto de venta, al elegir un cliente frecuente, sus descuentos se aplican solos.
            </p>
          </div>
        </div>

        {/* Pestañas */}
        <div style={{ display: "flex", gap: 8, marginTop: 14, borderBottom: "1.5px solid var(--line)" }}>
          {[
            ["discounts", "🏷️ Descuentos"],
            ["customers", "⭐ Clientes frecuentes"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              style={{
                border: "none",
                background: "none",
                cursor: "pointer",
                padding: "8px 12px",
                fontSize: 14,
                fontWeight: tab === id ? 800 : 600,
                color: tab === id ? "var(--primary)" : "var(--muted)",
                borderBottom: tab === id ? "2.5px solid var(--primary)" : "2.5px solid transparent",
                marginBottom: -1.5,
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {tab === "discounts" && (
        <>
          {/* Métricas */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            {[
              ["Descuentos activos", activeCount, `de ${promotions.length} en total`],
              ["Automáticos", autoCount, "se aplican solos"],
              ["Solo frecuentes", loyaltyCount, "para clientes del club"],
            ].map(([label, value, hint]) => (
              <div key={label} className="panel" style={{ padding: 14 }}>
                <small className="muted" style={{ display: "block", fontSize: 11, textTransform: "uppercase", letterSpacing: ".05em" }}>{label}</small>
                <strong style={{ fontSize: 26, display: "block", lineHeight: 1.1 }}>{value}</strong>
                <span className="muted" style={{ fontSize: 12 }}>{hint}</span>
              </div>
            ))}
          </div>

          <section className="panel" style={{ padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0 }}>Descuentos</h3>
                <p className="muted" style={{ margin: "2px 0 0", fontSize: 13 }}>Todos los descuentos configurados para el punto de venta.</p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar por nombre o código…"
                  style={{ minWidth: 200 }}
                />
                <Button variant="primary" onClick={openCreate}>+ Nuevo descuento</Button>
              </div>
            </div>
            {visiblePromos.length === 0 ? (
              <div className="state-card info" style={{ textAlign: "center", padding: 24 }}>
                <strong>Aún no hay descuentos{search ? " que coincidan" : ""}</strong>
                <p style={{ margin: "6px 0 0" }}>Crea tu primer descuento con “+ Nuevo descuento”.</p>
              </div>
            ) : (
              <DataTable
                movil={{ tituloCol: 'name', subCol: 'reward', valorCol: 'min_amount', valorEtiqueta: 'compra mínima', bordeCol: 'status' }} rows={visiblePromos} pageSize={10} searchable={false} columns={discountColumns} />
            )}
          </section>
        </>
      )}

      {tab === "customers" && (
        <section className="panel" style={{ padding: 16 }}>
          <div className="state-card info" style={{ marginBottom: 14 }}>
            <strong>¿Qué es un cliente frecuente?</strong>
            <p style={{ margin: "4px 0 0" }}>
              Marca aquí a tus clientes del club de fidelidad. En el POS, cuando elijas a uno de ellos, los descuentos marcados como <strong>“Solo frecuentes”</strong> se aplicarán automáticamente.
            </p>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0 }}>Clientes frecuentes</h3>
              <p className="muted" style={{ margin: "2px 0 0", fontSize: 13 }}>
                {loyaltyCustomers} de {customers.length} cliente(s) marcados como frecuentes.
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                value={custSearch}
                onChange={(e) => setCustSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") loadCustomers(); }}
                placeholder="Buscar cliente por nombre o documento…"
                style={{ minWidth: 240 }}
              />
              <Button onClick={loadCustomers} disabled={custLoading}>{custLoading ? "Buscando…" : "Buscar"}</Button>
            </div>
          </div>

          {custLoading ? (
            <p className="muted">Cargando clientes…</p>
          ) : customers.length === 0 ? (
            <div className="state-card info" style={{ textAlign: "center", padding: 24 }}>
              <strong>Sin clientes para mostrar</strong>
              <p style={{ margin: "6px 0 0" }}>Registra clientes desde el módulo Clientes o al vender en el POS.</p>
            </div>
          ) : (
            <div className="rpt-tbl-wrap">
              <table className="rpt-tbl">
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th>Documento</th>
                    <th>Compras</th>
                    <th>Total gastado</th>
                    <th>Frecuente</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => (
                    <tr key={c.id} style={c.is_loyalty ? { background: "var(--primary-bg, rgba(16,122,111,.06))" } : undefined}>
                      <td><strong>{c.customer_name}</strong></td>
                      <td>{c.customer_document || <span className="muted">—</span>}</td>
                      <td>{Number(c.sales_count || 0)}</td>
                      <td>{money(c.total_spent || 0)}</td>
                      <td>
                        <Badge type={c.is_loyalty ? "success" : "neutral"}>
                          {c.is_loyalty ? "⭐ Frecuente" : "Regular"}
                        </Badge>
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant={c.is_loyalty ? "danger" : "primary"}
                          onClick={() => toggleCustomerLoyalty(c)}
                          disabled={custSavingId === c.id}
                        >
                          {custSavingId === c.id
                            ? "…"
                            : c.is_loyalty
                              ? "Quitar del club"
                              : "Hacer frecuente"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Modal crear / editar descuento */}
      {Modal && (
        <Modal
          open={modalOpen}
          title={editId ? "Editar descuento" : "Nuevo descuento"}
          width="md"
          onClose={closeModal}
          footer={
            <div className="btn-row">
              <Button onClick={closeModal}>Cancelar</Button>
              <Button variant="primary" onClick={saveDiscount}>Guardar descuento</Button>
            </div>
          }
        >
          <div style={{ display: "grid", gap: 14 }}>
            <div className="form-grid two">
              <Field label="Nombre del descuento">
                <input
                  value={promoForm?.name || ""}
                  onChange={(e) => setField("name", e.target.value)}
                  placeholder="Ej. 10% en toda la compra"
                />
              </Field>
              <Field label="Código">
                <input
                  value={promoForm?.code || ""}
                  onChange={(e) => setField("code", e.target.value.toUpperCase())}
                  placeholder="DESC-1234"
                />
              </Field>
            </div>

            {/* Beneficio */}
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>Beneficio</label>
              <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
                {[
                  ["percent", "% de descuento"],
                  ["fixed_total", "Monto fijo S/"],
                  ["buy_x_pay_y", "2x1 / NxM"],
                  ["bundle_price", "Precio de pack"],
                ].map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setField("reward_type", val)}
                    className={`btn ${rewardType === val ? "primary" : ""}`}
                    style={{ flex: "1 1 140px" }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div style={{ marginTop: 8 }}>
                {isNxM ? (
                  <div style={{ display: "flex", gap: 10 }}>
                    <Field label="Lleva (unidades)">
                      <input type="number" min="2" step="1" value={promoForm?.buy_qty || 2}
                        onChange={(e) => setField("buy_qty", Number(e.target.value))} />
                    </Field>
                    <Field label="Paga (unidades)">
                      <input type="number" min="1" step="1" value={promoForm?.pay_qty || 1}
                        onChange={(e) => setField("pay_qty", Number(e.target.value))} />
                    </Field>
                  </div>
                ) : isBundle ? (
                  <div style={{ display: "flex", gap: 10 }}>
                    <Field label="Unidades del pack">
                      <input type="number" min="2" step="1" value={promoForm?.buy_qty || 2}
                        onChange={(e) => setField("buy_qty", Number(e.target.value))} />
                    </Field>
                    <Field label="Precio del pack (S/)">
                      <input type="number" min="0" step="0.10" value={promoForm?.bundle_price || 0}
                        onChange={(e) => setField("bundle_price", Number(e.target.value))} />
                    </Field>
                  </div>
                ) : isFixed ? (
                  <Field label="Monto a descontar (S/)">
                    <input
                      type="number" min="0" step="0.01"
                      value={promoForm?.discount_amount || 0}
                      onChange={(e) => setField("discount_amount", Number(e.target.value))}
                    />
                  </Field>
                ) : (
                  <Field label="Porcentaje de descuento (%)">
                    <input
                      type="number" min="0" max="100" step="0.5"
                      value={promoForm?.discount_percent || 0}
                      onChange={(e) => setField("discount_percent", Number(e.target.value))}
                    />
                  </Field>
                )}
              </div>
            </div>

            {/* Para quién */}
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>¿Para quién es?</label>
              <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
                {[
                  [false, "Todos los clientes"],
                  [true, "Solo clientes frecuentes"],
                ].map(([val, label]) => (
                  <button
                    key={String(val)}
                    type="button"
                    onClick={() => setField("requires_loyalty", val)}
                    className={`btn ${!!promoForm?.requires_loyalty === val ? "primary" : ""}`}
                    style={{ flex: "1 1 180px" }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {promoForm?.requires_loyalty && (
                <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>
                  Se aplicará automáticamente en el POS cuando elijas un cliente marcado como frecuente (pestaña “Clientes frecuentes”).
                </p>
              )}
            </div>

            {/* Cómo se aplica */}
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>¿Cómo se aplica?</label>
              <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
                {[
                  ["auto", "Automático", "Se aplica solo al cumplir la condición."],
                  ["coupon", "Con cupón", "El cajero escribe el código en el POS."],
                  ["manual", "Manual", "El cajero lo elige de una lista en el POS."],
                ].map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setField("apply_mode", val)}
                    className={`btn ${(promoForm?.apply_mode || "auto") === val ? "primary" : ""}`}
                    style={{ flex: "1 1 120px", flexDirection: "column", alignItems: "flex-start", height: "auto", padding: "8px 10px", textAlign: "left" }}
                    title={label}
                  >
                    <strong style={{ fontSize: 13 }}>{label}</strong>
                  </button>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>
                {(promoForm?.apply_mode || "auto") === "coupon"
                  ? "El cajero escribe el código en el POS para activarlo."
                  : (promoForm?.apply_mode || "auto") === "manual"
                    ? "El cajero lo elige de una lista en el panel de promociones del POS."
                    : "Se aplica solo cuando la compra cumple la condición (monto mínimo, cliente frecuente, etc.)."}
              </p>
            </div>

            <div className="form-grid two">
              <Field label="Compra mínima (S/) — opcional">
                <input
                  type="number" min="0" step="0.01"
                  value={promoForm?.min_amount || 0}
                  onChange={(e) => setField("min_amount", Number(e.target.value))}
                  placeholder="0 = sin mínimo"
                />
              </Field>
              <Field label="Vence (opcional)">
                <input
                  type="date"
                  value={promoForm?.valid_until || ""}
                  onChange={(e) => setField("valid_until", e.target.value)}
                />
              </Field>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={!!promoForm?.stackable}
                onChange={(e) => setField("stackable", e.target.checked)}
              />
              Se puede combinar con otros descuentos
            </label>
          </div>
        </Modal>
      )}

      {/* Confirmación de borrado */}
      {Modal && (
        <Modal
          open={!!confirm}
          title={confirm?.title || "Confirmar"}
          width="sm"
          onClose={() => setConfirm(null)}
          footer={
            <div className="btn-row">
              <Button onClick={() => setConfirm(null)}>Cancelar</Button>
              <Button variant="danger" onClick={() => confirm?.onOk?.()}>Eliminar</Button>
            </div>
          }
        >
          <p style={{ margin: 0 }}>{confirm?.body}</p>
        </Modal>
      )}

      {/* Productos que cubre la promoción */}
      {Modal && (
        <Modal
          open={!!productsModal}
          title={`Productos de "${productsModal?.name || productsModal?.code || ''}"`}
          onClose={() => setProductsModal(null)}
        >
          {productsModal && (() => {
            const scope = String(productsModal.scope_type || "").toLowerCase();
            const ids = promoProductIds(productsModal);
            if (scope === "category" || scope === "categoria") {
              return <p style={{ margin: 0 }}>Esta promoción aplica por <strong>categoría</strong> de producto.</p>;
            }
            if (scope === "all" || (!ids.length && scope !== "product")) {
              return <p style={{ margin: 0 }}>Esta promoción aplica a <strong>todos los productos</strong>.</p>;
            }
            if (!ids.length) return <p className="muted" style={{ margin: 0 }}>Sin productos asociados.</p>;
            if (prodLoading && !prodIndex) return <p className="muted" style={{ margin: 0 }}>Cargando productos…</p>;
            return (
              <div>
                <p className="muted" style={{ margin: "0 0 8px" }}>{ids.length} producto(s) en esta promoción:</p>
                <ul style={{ maxHeight: 320, overflowY: "auto", margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
                  {ids.map((id) => (
                    <li key={id}>{(prodIndex && prodIndex[id]) || `Producto #${id}`}</li>
                  ))}
                </ul>
              </div>
            );
          })()}
        </Modal>
      )}
    </div>
  );
}
