/**
 * PjgFactSalud — Tipos de entidades del frontend
 * Alineados 1:1 con el modelo de base de datos (snake_case → camelCase)
 *
 * Uso en JSDoc:
 *   @param {import('./entities.js').Product} product
 *
 * O importar directamente si el proyecto migra a TypeScript:
 *   import type { Product } from './entities'
 *
 * CONVENCIÓN:
 *   - Todos los IDs son `number` (bigint de Postgres)
 *   - Fechas son string ISO: "2026-06-28" o "2026-06-28T15:30:00.000Z"
 *   - Decimales son `number` (JS no distingue decimal/float)
 *   - JSON columns son objetos/arrays tipados
 *   - Campos opcionales: pueden ser `undefined` (no en respuesta) o `null` (en DB)
 */

// ═══════════════════════════════════════════════════════════════════
// IDENTIDAD / MULTICOMPAÑÍA
// ═══════════════════════════════════════════════════════════════════

/** @typedef {'emprendedor'|'ejecutivo'|'corporativo'} PlanId */
/** @typedef {'admin'|'qf'|'caja'|'almacen'} UserRole */
/** @typedef {'beta'|'production'} SunatMode */

/**
 * @typedef {Object} Plan
 * @property {string}   id                  - PK: 'emprendedor'|'ejecutivo'|'corporativo'
 * @property {string}   name                - Nombre visible
 * @property {number}   price               - Precio mensual S/
 * @property {number}   maxUsers            - Máximo de usuarios
 * @property {number|null} maxInvoicesMonth - null = ilimitado
 * @property {string[]} features            - Array de feature keys
 * @property {string}   color               - Hex color del plan
 * @property {string}   badge               - Emoji del plan
 * @property {boolean}  isActive
 * @property {number}   sortOrder
 */

/**
 * @typedef {Object} Company
 * @property {number}   id
 * @property {string}   slug                - Subdominio: 'pjg', 'capital'
 * @property {string}   nombreComercial
 * @property {string}   razonSocial
 * @property {string}   ruc                 - 11 dígitos
 * @property {string}   [domainAlias]       - Dominio propio
 * @property {string}   [telefono]
 * @property {string}   [email]
 * @property {string}   [web]
 * @property {string}   [direccion]
 * @property {string}   [ubigeo]
 * @property {string}   [distrito]
 * @property {string}   [provincia]
 * @property {string}   departamento
 * @property {string}   [qfResponsable]
 * @property {string}   [cmpQf]
 * @property {string}   [nroAutorizacion]
 * @property {SunatMode} sunatMode
 * @property {string}   [sunatSolUser]
 * @property {string}   [sunatCertPath]
 * @property {string}   serieBoleta
 * @property {string}   serieFactura
 * @property {string}   serieNotaVenta
 * @property {string}   serieNc
 * @property {string}   serieNd
 * @property {string}   [logoData]          - Base64
 * @property {string}   accentColor         - Hex color
 * @property {Record<string,unknown>} [configJson]
 * @property {boolean}  isActive
 * @property {PlanId}   planId
 * @property {string}   [planStartsAt]
 * @property {string}   [planExpiresAt]
 * @property {string}   [planName]          - Calculado
 * @property {number}   [planPrice]         - Calculado
 * @property {number}   [userCount]         - Calculado
 */

/**
 * @typedef {Object} User
 * @property {number}   id
 * @property {number}   companyId
 * @property {string}   name
 * @property {string}   email
 * @property {UserRole} role
 * @property {boolean}  isActive
 */

/**
 * @typedef {Object} AuthToken
 * @property {'Bearer'} tokenType
 * @property {number}   expiresIn
 * @property {string}   accessToken
 * @property {string}   scope
 * @property {Pick<User,'id'|'name'|'email'|'role'>} user
 * @property {{id:number,slug:string,nombreComercial:string,logoData?:string,accentColor:string,planId:PlanId}} [company]
 */

// ═══════════════════════════════════════════════════════════════════
// CATÁLOGO FARMACÉUTICO
// ═══════════════════════════════════════════════════════════════════

/** @typedef {'ok'|'warning'|'digemid'|'rx'|'cold'} ProductStatus */
/** @typedef {'venta_libre'|'receta'} SaleCondition */
/** @typedef {'vigente'|'suspendido'|'cancelado'} RegistryStatus */
/** @typedef {'gravado'|'exonerado'|'inafecto'} IgvCondition */

/**
 * @typedef {Object} PresentationMode
 * @property {'unidad'|'blister'|'caja'} mode
 * @property {number} units   - Unidades contenidas
 * @property {number} price   - Precio de la presentación
 * @property {string} [label]
 */

/**
 * @typedef {Object} Product
 * @property {number}           id
 * @property {number}           companyId
 * @property {string}           name
 * @property {string}           [genericName]
 * @property {string}           [chemicalCompound]
 * @property {string}           [concentration]
 * @property {string}           [pharmaceuticalForm]
 * @property {string}           [presentation]
 * @property {PresentationMode[]} [presentationModes]
 * @property {string}           [barcode]
 * @property {string}           [lot]
 * @property {string}           [rs]
 * @property {string}           [sanitaryRegistry]
 * @property {RegistryStatus}   registryStatus
 * @property {string}           [expiry]        - ISO date
 * @property {number}           stock          - Calculado desde lotes aprobados
 * @property {number}           minStock
 * @property {number}           price
 * @property {number}           cost
 * @property {ProductStatus}    status
 * @property {SaleCondition}    sale
 * @property {string}           [conditionSale]
 * @property {string}           [location]
 * @property {boolean}          fefo
 * @property {number}           [providerId]
 * @property {number}           [categoryId]
 * @property {string}           [atcCode]
 * @property {string}           [digemidCode]
 * @property {string}           [sanitaryGroup]
 * @property {string}           [therapeuticGroup]
 * @property {string}           [manufacturer]
 * @property {string}           [registryHolder]
 * @property {string}           [countryOrigin]
 * @property {string}           [batchCode]
 * @property {string}           [manufacturingDate]
 * @property {string}           [storageCondition]
 * @property {number}           [temperatureMin]
 * @property {number}           [temperatureMax]
 * @property {boolean}          controlled
 * @property {boolean}          coldChain
 * @property {boolean}          prescriptionRequired
 * @property {boolean}          digemidAlert
 * @property {string}           [alertCode]
 * @property {string}           [healthNotes]
 * @property {IgvCondition}     igvCondition
 * @property {string}           createdAt
 * @property {string}           updatedAt
 * @property {number}           [lotsStock]     - Calculado: suma de qty_available de lotes
 * @property {string}           [nearestExpiry] - Calculado: lote más próximo a vencer
 * @property {string}           [providerName]  - Join
 * @property {string}           [categoryName]  - Join
 * @property {ProductLot[]}     [lots]          - Relación
 */

/**
 * @typedef {Object} Category
 * @property {number} id
 * @property {number} companyId
 * @property {string} name
 * @property {string} [description]
 * @property {string} [atcCode]
 */

/**
 * @typedef {Object} Provider
 * @property {number}  id
 * @property {number}  companyId
 * @property {string}  name
 * @property {string}  [ruc]
 * @property {string}  [contact]
 * @property {string}  [contactEmail]
 * @property {string}  [phone]
 * @property {string}  [address]
 * @property {string}  [fiscalAddress]
 * @property {string}  [commercialContact]
 * @property {string}  [paymentTerms]
 * @property {number}  deliveryDays
 * @property {number}  qualityScore
 * @property {number}  onTimeRate
 * @property {number}  creditLimit
 * @property {string}  defaultCurrency
 * @property {'activo'|'inactivo'} status
 * @property {boolean} active
 * @property {string}  [notes]
 */

// ═══════════════════════════════════════════════════════════════════
// INVENTARIO Y ALMACENES
// ═══════════════════════════════════════════════════════════════════

/** @typedef {'ok'|'warning'|'critical'|'digemid'|'agotado'} LotStatus */
/** @typedef {'aprobado'|'observado'|'rechazado'} QualityStatus */

/**
 * @typedef {Object} ProductLot
 * @property {number}        id
 * @property {number}        companyId
 * @property {number}        productId
 * @property {string}        lot
 * @property {string}        [lotNumber]
 * @property {string}        [batchCode]
 * @property {string}        [manufacturingDate]
 * @property {string}        [expiry]
 * @property {string}        [expiryDate]
 * @property {number}        stock
 * @property {number}        qty
 * @property {number}        qtyAvailable
 * @property {number}        qtyReserved
 * @property {number}        blockedQty
 * @property {number}        minStock
 * @property {number}        cost
 * @property {number}        price
 * @property {string}        [location]
 * @property {number}        [warehouseId]
 * @property {number}        [locationId]
 * @property {LotStatus}     status
 * @property {QualityStatus} qualityStatus
 * @property {boolean}       digemidAlert
 * @property {string}        [alertCode]
 * @property {string}        [quarantineReason]
 * @property {string}        [lastCountedAt]
 * @property {number}        [purchaseOrderId]
 * @property {string}        [notes]
 */

/**
 * @typedef {Object} Warehouse
 * @property {number}  id
 * @property {number}  companyId
 * @property {string}  code
 * @property {string}  name
 * @property {'almacen'|'mostrador'|'virtual'} type
 * @property {string}  [address]
 * @property {string}  [phone]
 * @property {string}  [responsible]
 * @property {boolean} isDefault
 * @property {string}  status
 * @property {string}  [notes]
 */

/**
 * @typedef {Object} WarehouseLocation
 * @property {number}  id
 * @property {number}  warehouseId
 * @property {number}  [parentId]
 * @property {string}  code
 * @property {string}  name
 * @property {string}  [zone]
 * @property {'rack'|'bandeja'|'nevera'} type
 * @property {boolean} coldChain
 * @property {number}  [temperatureMin]
 * @property {number}  [temperatureMax]
 * @property {string}  usage
 * @property {boolean} isVirtual
 * @property {boolean} allowSales
 * @property {boolean} allowReceipts
 * @property {number}  sortOrder
 * @property {string}  status
 */

// ═══════════════════════════════════════════════════════════════════
// VENTAS POS
// ═══════════════════════════════════════════════════════════════════

/** @typedef {'boleta'|'factura'|'nota_venta'} DocumentType */
/** @typedef {'efectivo'|'yape'|'plin'|'tarjeta'|'transferencia'|'mixto'} PaymentMethod */
/** @typedef {'emitido'|'anulado'|'devuelto'} SaleStatus */
/** @typedef {'pendiente_envio'|'enviado'|'aceptado'|'rechazado'|'error'} SunatStatus */
/** @typedef {'open'|'closed'} CashSessionStatus */

/**
 * @typedef {Object} RxData
 * @property {string}  num
 * @property {string}  doctor
 * @property {string}  cmp
 * @property {string}  date
 * @property {string}  [validity]
 * @property {string}  [patientName]
 * @property {string}  [patientDoc]
 */

/**
 * @typedef {Object} CashSession
 * @property {number}            id
 * @property {number}            companyId
 * @property {string}            code
 * @property {string}            [terminalCode]
 * @property {string}            [storeCode]
 * @property {number}            [userId]
 * @property {string}            [openedByName]
 * @property {string}            [shift]
 * @property {string}            currency
 * @property {number}            openingAmount
 * @property {number}            expectedCash
 * @property {number}            expectedYape
 * @property {number}            expectedPlin
 * @property {number}            expectedCard
 * @property {number}            expectedTransfer
 * @property {number}            [countedCash]
 * @property {number}            [countedYape]
 * @property {number}            [countedPlin]
 * @property {number}            [countedCard]
 * @property {number}            [countedTransfer]
 * @property {number}            totalSales
 * @property {number}            difference
 * @property {unknown}           [denominationsJson]
 * @property {unknown}           [closureJson]
 * @property {CashSessionStatus} status
 * @property {string}            approvalStatus
 * @property {string}            [notes]
 * @property {string}            [openedAt]
 * @property {string}            [closedAt]
 * @property {number}            [closedBy]
 * @property {string}            [closedByName]
 * @property {string}            [ipAddress]
 */

/**
 * @typedef {Object} Sale
 * @property {number}        id
 * @property {number}        companyId
 * @property {number}        [cashSessionId]
 * @property {number}        [userId]
 * @property {number}        [documentSeriesId]
 * @property {string}        number
 * @property {string}        [series]
 * @property {number}        [correlative]
 * @property {DocumentType}  documentType
 * @property {string}        [companyRuc]
 * @property {string}        [terminalCode]
 * @property {string}        [customerName]
 * @property {string}        [customerDocument]
 * @property {PaymentMethod} paymentMethod
 * @property {Record<string,number>} [mixedPaymentsJson]
 * @property {number}        base
 * @property {number}        igv
 * @property {number}        total
 * @property {number}        grossTotal
 * @property {number}        discountTotal
 * @property {unknown}       [promotionSummaryJson]
 * @property {string}        [loyaltyCustomerCode]
 * @property {number}        loyaltyPointsEarned
 * @property {number}        loyaltyPointsUsed
 * @property {RxData}        [rxData]
 * @property {SaleStatus}    status
 * @property {SunatStatus}   sunatStatus
 * @property {string}        [cdr]
 * @property {string}        [xmlPath]
 * @property {string}        [pdfPath]
 * @property {string}        greenterMode
 * @property {string}        dispatchStatus
 * @property {string}        dispatchMethod
 * @property {string}        [dispatchAddress]
 * @property {string}        [dispatchTrackingCode]
 * @property {number}        creditNoteTotal
 * @property {number}        debitNoteTotal
 * @property {string}        [lastCreditNoteCode]
 * @property {string}        [lastDebitNoteCode]
 * @property {string}        [sunatVoidStatus]
 * @property {string}        [sunatVoidReason]
 * @property {string}        [sunatDeadlineAt]
 * @property {string}        [cancelledAt]
 * @property {string}        [cancelReason]
 * @property {string}        [preparedAt]
 * @property {string}        [dispatchedAt]
 * @property {string}        [deliveredAt]
 * @property {string}        createdAt
 * @property {string}        updatedAt
 * @property {SaleItem[]}    [items]
 */

/**
 * @typedef {Object} SaleItem
 * @property {number}  id
 * @property {number}  companyId
 * @property {number}  saleId
 * @property {number}  [productId]
 * @property {number}  [productLotId]
 * @property {string}  productName
 * @property {string}  [lot]
 * @property {string}  [sanitaryRegistry]
 * @property {number}  qty
 * @property {number}  unitPrice
 * @property {number}  grossTotal
 * @property {number}  discountAmount
 * @property {number}  [netUnitPrice]
 * @property {number}  total
 * @property {unknown} [promotionDetailsJson]
 * @property {boolean} [prescriptionRequired]
 * @property {boolean} [controlled]
 * @property {boolean} [digemidAlert]
 * @property {SaleCondition} [sale]
 */

/**
 * Ítem en el carrito del POS (antes de ser guardado como SaleItem)
 * @typedef {SaleItem & {
 *   presentationMode?: PresentationMode,
 *   presentationQty?: number,
 *   appliedPromotions?: AppliedPromotion[],
 * }} CartItem
 */

/**
 * @typedef {Object} AppliedPromotion
 * @property {number} promotionId
 * @property {string} code
 * @property {string} rewardType
 * @property {number} discountAmount
 */

// ═══════════════════════════════════════════════════════════════════
// COMPRAS
// ═══════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} PurchaseOrder
 * @property {number}  id
 * @property {number}  companyId
 * @property {string}  [code]
 * @property {number}  [providerId]
 * @property {number}  [userId]
 * @property {number}  [rfqId]
 * @property {string}  [invoice]
 * @property {string}  documentType
 * @property {string}  [date]
 * @property {string}  [dueDate]
 * @property {string}  paymentMethod
 * @property {string}  [paymentTerms]
 * @property {'borrador'|'confirmada'|'recibida'|'cerrada'|'cancelada'} status
 * @property {string}  billingPolicy
 * @property {string}  [trackingStatus]
 * @property {string}  [expectedDeliveryDate]
 * @property {number}  [leadTimeDays]
 * @property {boolean} dropshipping
 * @property {string}  [shipToCustomer]
 * @property {string}  [matchStatus]
 * @property {number}  total
 * @property {number}  receivedTotal
 * @property {number}  pendingTotal
 * @property {number}  [approvedBy]
 * @property {string}  [approvedAt]
 * @property {string}  [cancelledAt]
 * @property {string}  [cancelReason]
 * @property {string}  [notes]
 * @property {string}  createdAt
 * @property {string}  updatedAt
 * @property {PurchaseOrderItem[]} [items]
 * @property {Provider} [provider]
 */

/**
 * @typedef {Object} PurchaseOrderItem
 * @property {number} id
 * @property {number} companyId
 * @property {number} purchaseOrderId
 * @property {number} [productId]
 * @property {string} [lot]
 * @property {string} [expiry]
 * @property {number} qty
 * @property {number} paidQty
 * @property {number} bonusQty
 * @property {number} cost
 * @property {number} effectiveUnitCost
 * @property {number} [temperatureReceived]
 * @property {string} status
 * @property {'normal'|'bonificacion'} lineType
 */

// ═══════════════════════════════════════════════════════════════════
// DIGEMID
// ═══════════════════════════════════════════════════════════════════

/** @typedef {'alta'|'media'|'baja'} AlertSeverity */

/**
 * @typedef {Object} DigemidAlert
 * @property {number}        id
 * @property {number}        companyId
 * @property {string}        [code]
 * @property {string}        title
 * @property {string}        [product]
 * @property {string}        [active]
 * @property {string}        [lot]
 * @property {string}        type
 * @property {AlertSeverity} severity
 * @property {'activa'|'cerrada'} status
 * @property {string}        source
 * @property {string}        [publishedAt]
 * @property {string}        [url]
 * @property {string}        [action]
 * @property {number}        [localAffected] - Calculado
 */

// ═══════════════════════════════════════════════════════════════════
// PROMOCIONES Y FIDELIZACIÓN
// ═══════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} SalePromotion
 * @property {number}  id
 * @property {number}  companyId
 * @property {string}  code
 * @property {string}  [name]
 * @property {'coupon'|'automatic'|'bxgy'|'bundle'} type
 * @property {string}  [description]
 * @property {'auto'|'manual'} applyMode
 * @property {'percent'|'fixed'|'free_item'|'bundle_price'} rewardType
 * @property {'all'|'product'|'category'} scopeType
 * @property {number[]} [productIdsJson]
 * @property {number[]} [categoryIdsJson]
 * @property {number}  [value]
 * @property {number}  discountPercent
 * @property {number}  discountAmount
 * @property {number}  [maxDiscountAmount]
 * @property {number}  minQty
 * @property {number}  minAmount
 * @property {number}  [buyQty]
 * @property {number}  [payQty]
 * @property {number}  [freeQty]
 * @property {number}  [bundlePrice]
 * @property {string}  [validFrom]
 * @property {string}  [validUntil]
 * @property {'activo'|'inactivo'|'expirado'} status
 * @property {number}  [maxUses]
 * @property {number}  usedCount
 * @property {number}  [customerLimit]
 * @property {number}  priority
 * @property {boolean} stackable
 * @property {boolean} autoApply
 * @property {boolean} requiresLoyalty
 * @property {string}  [loyaltyLevel]
 * @property {number}  pointsMultiplier
 */

/**
 * @typedef {Object} CustomerLoyaltyAccount
 * @property {number} id
 * @property {number} companyId
 * @property {string} customerDocument
 * @property {string} [customerName]
 * @property {'base'|'plata'|'oro'|'platino'} level
 * @property {number} pointsBalance
 * @property {number} pointsLifetime
 * @property {'activo'|'inactivo'} status
 */

// ═══════════════════════════════════════════════════════════════════
// DOCUMENTOS SUNAT
// ═══════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} DocumentSeries
 * @property {number}  id
 * @property {number}  companyId
 * @property {string}  [companyRuc]
 * @property {string}  [terminalCode]
 * @property {string}  documentType
 * @property {string}  [sunatCode]
 * @property {string}  series
 * @property {number}  nextNumber
 * @property {number}  padding
 * @property {boolean} isDefault
 * @property {boolean} active
 * @property {string}  [description]
 * @property {string}  [lastIssuedAt]
 * @property {string}  [lastIssuedNumber]
 */

// ═══════════════════════════════════════════════════════════════════
// DIAGNÓSTICO IA
// ═══════════════════════════════════════════════════════════════════

/**
 * @typedef {Object} DiagnosticCondition
 * @property {number}  id
 * @property {string}  code           - 'GAST-001'
 * @property {string}  name
 * @property {string}  [icd10]
 * @property {string}  [category]
 * @property {boolean} prescription   - ¿Exige receta?
 * @property {string}  [alarmSigns]
 * @property {string}  [referralNote]
 * @property {string}  [notes]
 */

/**
 * @typedef {Object} DiagnosticMedication
 * @property {number}  id
 * @property {string}  conditionCode
 * @property {string}  drugName
 * @property {string}  [productBarcode]
 * @property {boolean} isOtc
 * @property {string}  [adultDose]
 * @property {string}  [pediatricNote]
 * @property {'A'|'B'|'C'|'D'|'X'} [pregnancyCat]
 * @property {string}  [notes]
 */

// ═══════════════════════════════════════════════════════════════════
// PLAN GATE (solo frontend)
// ═══════════════════════════════════════════════════════════════════

/**
 * @typedef {(
 *  'sunat'|'notas_credito_debito'|'cotizacion'|'presentacion_unidades'|
 *  'alertas_caducidad'|'alerta_receta'|'reportes_gestion'|
 *  'fidelizacion_descuentos'|'digemid_registro'|'multi_lotes'|
 *  'asistente_ia'|'alertas_digemid'|'registro_clientes'|'capacitacion_presencial'|
 *  'observatorio_precios'|'recargas_yape'|'transferencias_locales'|
 *  'guia_remision'|'cuentas_pagar'|'cuentas_cobrar'|
 *  'invoices_unlimited'|'users_6'|'users_12'
 * )} FeatureKey
 */

/**
 * @typedef {Object} PlanGateContext
 * @property {PlanId}  planId
 * @property {(feature: FeatureKey) => boolean} can
 * @property {{maxUsers: number, maxInvoicesMonth: number|null}} limits
 */
