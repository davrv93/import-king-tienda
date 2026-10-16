// Datos de demostración (semillas) que antes vivían en core/shared.jsx. Ninguno
// hace falta para arrancar la app: solo los usan el catálogo, el inventario y
// el Command Center.
import { IGV } from '../lib/format.js';

const PROVIDERS = [
  { id: 1, name: 'Distribuidora Farma SAC' },
  { id: 2, name: 'Laboratorios Unidos' },
  { id: 3, name: 'MediSupply Peru' },
];

const CATEGORIES = [
  { id: 1, name: 'Analgésicos' },
  { id: 2, name: 'Antiinflamatorios' },
  { id: 3, name: 'Antibióticos' },
  { id: 4, name: 'Digestivos' },
  { id: 5, name: 'Electrolitos' },
];

// Semilla de productos — estado mutable gestionado como useState en App
const PRODUCTS_INITIAL = [
  {
    id:1, name:'Paracetamol 500mg', genericName:'Paracetamol', chemicalCompound:'Paracetamol', concentration:'500 mg', pharmaceuticalForm:'Tableta', presentation:'Blíster x 10',
    sanitaryRegistry:'EE-01234', rs:'EE-01234', registryStatus:'vigente', conditionSale:'Venta sin receta médica', sale:'venta_libre', atcCode:'N02BE01', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'Analgésico / antipirético',
    manufacturer:'Laboratorios Unidos', registryHolder:'Laboratorios Unidos S.A.', countryOrigin:'Perú', barcode:'775100000002',
    lot:'PAR-B-2026', batchCode:'PAR-B-2026', expiry:'2027-10-15', manufacturingDate:'2025-10-15', stock:120, minStock:30, price:4.5, cost:2.7, status:'ok', location:'A2', fefo:true,
    providerId:1, categoryId:1, storageCondition:'Conservar a temperatura ambiente no mayor a 30°C', temperatureMin:15, temperatureMax:30, controlled:false, coldChain:false, prescriptionRequired:false,
    digemidAlert:false, alertCode:'', healthNotes:'Verificar integridad del envase y fecha de vencimiento antes de dispensar.'
  },
  {
    id:2, name:'Paracetamol 500mg', genericName:'Paracetamol', chemicalCompound:'Paracetamol', concentration:'500 mg', pharmaceuticalForm:'Tableta', presentation:'Unidad',
    sanitaryRegistry:'EE-01234', rs:'EE-01234', registryStatus:'vigente', conditionSale:'Venta sin receta médica', sale:'venta_libre', atcCode:'N02BE01', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'Analgésico / antipirético',
    manufacturer:'Laboratorios Unidos', registryHolder:'Laboratorios Unidos S.A.', countryOrigin:'Perú', barcode:'775100000003',
    lot:'PAR-U-2026', batchCode:'PAR-U-2026', expiry:'2027-10-15', manufacturingDate:'2025-10-15', stock:800, minStock:80, price:0.5, cost:0.28, status:'ok', location:'A3', fefo:false,
    providerId:1, categoryId:1, storageCondition:'Conservar a temperatura ambiente no mayor a 30°C', temperatureMin:15, temperatureMax:30, controlled:false, coldChain:false, prescriptionRequired:false,
    digemidAlert:false, alertCode:'', healthNotes:'Venta fraccionada permitida si se conserva trazabilidad de lote.'
  },
  {
    id:3, name:'Ibuprofeno 400mg', genericName:'Ibuprofeno', chemicalCompound:'Ibuprofeno', concentration:'400 mg', pharmaceuticalForm:'Tableta recubierta', presentation:'Blíster x 10',
    sanitaryRegistry:'EE-02210', rs:'EE-02210', registryStatus:'vigente', conditionSale:'Venta sin receta médica', sale:'venta_libre', atcCode:'M01AE01', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'AINE',
    manufacturer:'Farma Andina', registryHolder:'Farma Andina S.A.C.', countryOrigin:'Perú', barcode:'775200000001',
    lot:'IBU-B-2026', batchCode:'IBU-B-2026', expiry:'2027-06-30', manufacturingDate:'2025-06-30', stock:70, minStock:20, price:7.5, cost:4.2, status:'ok', location:'B1', fefo:true,
    providerId:2, categoryId:2, storageCondition:'Conservar protegido de humedad y luz', temperatureMin:15, temperatureMax:30, controlled:false, coldChain:false, prescriptionRequired:false,
    digemidAlert:false, alertCode:'', healthNotes:'Validar contraindicaciones informadas por el QF.'
  },
  {
    id:4, name:'Omeprazol 20mg', genericName:'Omeprazol', chemicalCompound:'Omeprazol', concentration:'20 mg', pharmaceuticalForm:'Cápsula gastrorresistente', presentation:'Blíster x 10',
    sanitaryRegistry:'EE-04004', rs:'EE-04004', registryStatus:'vigente', conditionSale:'Venta con receta médica', sale:'receta', atcCode:'A02BC01', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'Inhibidor bomba de protones',
    manufacturer:'Laboratorios Unidos', registryHolder:'Laboratorios Unidos S.A.', countryOrigin:'Perú', barcode:'775400000001',
    lot:'OME-2026', batchCode:'OME-2026', expiry:'2027-03-31', manufacturingDate:'2025-03-31', stock:60, minStock:15, price:6.8, cost:3.6, status:'warning', location:'D1', fefo:true,
    providerId:2, categoryId:4, storageCondition:'Conservar en lugar fresco y seco', temperatureMin:15, temperatureMax:30, controlled:false, coldChain:false, prescriptionRequired:true,
    digemidAlert:false, alertCode:'', healthNotes:'Requiere receta según condición configurada.'
  },
  {
    id:5, name:'Amoxicilina 500mg', genericName:'Amoxicilina', chemicalCompound:'Amoxicilina trihidrato', concentration:'500 mg', pharmaceuticalForm:'Cápsula', presentation:'Caja x 100',
    sanitaryRegistry:'EE-05005', rs:'EE-05005', registryStatus:'vigente', conditionSale:'Venta con receta médica', sale:'receta', atcCode:'J01CA04', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'Antibiótico betalactámico',
    manufacturer:'MediSupply Pharma', registryHolder:'MediSupply Peru S.A.C.', countryOrigin:'Perú', barcode:'775500000001',
    lot:'AMX-C-2026', batchCode:'AMX-C-2026', expiry:'2027-09-30', manufacturingDate:'2025-09-30', stock:12, minStock:20, price:65, cost:42, status:'rx', location:'RX1', fefo:true,
    providerId:3, categoryId:3, storageCondition:'Conservar a temperatura ambiente, protegido de humedad', temperatureMin:15, temperatureMax:30, controlled:false, coldChain:false, prescriptionRequired:true,
    digemidAlert:false, alertCode:'', healthNotes:'Antibiótico: exigir receta y registrar datos de prescripción.'
  },
  {
    id:6, name:'Sales de Rehidratación Oral', genericName:'Sales de rehidratación oral', chemicalCompound:'Cloruro de sodio + cloruro de potasio + citrato trisódico + glucosa', concentration:'Fórmula OMS por sobre', pharmaceuticalForm:'Polvo para solución oral', presentation:'Sobre',
    sanitaryRegistry:'EE-03003', rs:'EE-03003', registryStatus:'vigente', conditionSale:'Venta sin receta médica', sale:'venta_libre', atcCode:'A07CA', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'Electrolitos con carbohidratos',
    manufacturer:'MediSupply Pharma', registryHolder:'MediSupply Peru S.A.C.', countryOrigin:'Perú', barcode:'775300000001',
    lot:'SRO-2026', batchCode:'SRO-2026', expiry:'2027-12-31', manufacturingDate:'2025-12-31', stock:150, minStock:30, price:1.8, cost:0.92, status:'ok', location:'C1', fefo:true,
    providerId:3, categoryId:5, storageCondition:'Conservar en lugar seco', temperatureMin:15, temperatureMax:30, controlled:false, coldChain:false, prescriptionRequired:false,
    digemidAlert:false, alertCode:'', healthNotes:'Validar sello y lote en compras por volumen.'
  },
  {
    id:7, name:'Insulina NPH 100 UI/mL', genericName:'Insulina humana isófana', chemicalCompound:'Insulina NPH', concentration:'100 UI/mL', pharmaceuticalForm:'Suspensión inyectable', presentation:'Frasco ampolla 10 mL',
    sanitaryRegistry:'BE-07007', rs:'BE-07007', registryStatus:'vigente', conditionSale:'Venta con receta médica', sale:'receta', atcCode:'A10AC01', sanitaryGroup:'Producto biológico', therapeuticGroup:'Antidiabético',
    manufacturer:'Biofarma Cold', registryHolder:'Biofarma Cold Perú S.A.', countryOrigin:'Dinamarca', barcode:'775700000001',
    lot:'INS-2026', batchCode:'INS-2026', expiry:'2027-05-31', manufacturingDate:'2025-05-31', stock:18, minStock:8, price:42, cost:30, status:'cold', location:'FRIO1', fefo:true,
    providerId:3, categoryId:8, storageCondition:'Conservar refrigerado entre 2°C y 8°C. No congelar.', temperatureMin:2, temperatureMax:8, controlled:false, coldChain:true, prescriptionRequired:true,
    digemidAlert:false, alertCode:'', healthNotes:'Control obligatorio de cadena de frío y temperatura de recepción.'
  },
  {
    id:8, name:'Clonazepam 0.5mg', genericName:'Clonazepam', chemicalCompound:'Clonazepam', concentration:'0.5 mg', pharmaceuticalForm:'Tableta', presentation:'Blíster x 30',
    sanitaryRegistry:'EE-08008', rs:'EE-08008', registryStatus:'vigente', conditionSale:'Receta médica retenida / control especial', sale:'receta', atcCode:'N03AE01', sanitaryGroup:'Producto farmacéutico controlado', therapeuticGroup:'Benzodiacepina',
    manufacturer:'Neurofarma', registryHolder:'Neurofarma S.A.C.', countryOrigin:'Perú', barcode:'775800000001',
    lot:'CLZ-2026', batchCode:'CLZ-2026', expiry:'2027-02-28', manufacturingDate:'2025-02-28', stock:20, minStock:5, price:18, cost:10, status:'controlled', location:'CTRL1', fefo:true,
    providerId:2, categoryId:3, storageCondition:'Custodia bajo llave y control documentario', temperatureMin:15, temperatureMax:30, controlled:true, coldChain:false, prescriptionRequired:true,
    digemidAlert:false, alertCode:'', healthNotes:'No dispensar sin receta válida. Requiere control interno del QF.'
  }
];

// Genera stockRows// Genera stockRows estático una sola vez (no en render)
const STOCK_ROWS = Array.from({ length: 76 }).map((_, i) => {
  const base = PRODUCTS_INITIAL[i % PRODUCTS_INITIAL.length];
  return {
    id: i + 1,
    product: base.name, active: base.active, presentation: base.presentation,
    productId: base.id,
    lot: `${base.lot}-${Math.floor(i / PRODUCTS_INITIAL.length) + 1}`,
    rs: base.rs,
    expiry: i % 8 === 0 ? '2026-07-15' : base.expiry,
    stock: Math.max(1, base.stock - i * 2), min: 10,
    price: base.price, cost: base.cost, location: base.location,
    status: i % 13 === 0 ? 'critical' : i % 8 === 0 ? 'warning' : base.status,
    providerId: base.providerId,
    categoryId: base.categoryId,
  };
});

const SALES_SEED = Array.from({ length: 48 }).map((_, i) => ({
  id: i + 1,
  document: `${i % 5 === 0 ? 'F001' : 'B001'}-${String(1200 + i).padStart(6, '0')}`,
  customer: i % 4 === 0 ? 'Cliente con RUC' : 'Cliente varios',
  ruc: i % 4 === 0 ? `20${String(100000000 + i * 7).slice(0, 9)}` : '',
  cashier: ['Ana', 'Luis', 'María'][i % 3],
  method: ['efectivo', 'yape', 'plin', 'tarjeta', 'mixto'][i % 5],
  total: 18 + (i % 9) * 7.6,
  igv: (18 + (i % 9) * 7.6) * IGV / 1.18,
  margin: 4 + (i % 7) * 2.1,
  status: ['aceptado', 'pendiente', 'rechazado'][i % 9 === 0 ? 2 : i % 3 === 0 ? 1 : 0],
  date: `2026-06-${String((i % 22) + 1).padStart(2, '0')}`,
  notes: '',
}));

export {
  PROVIDERS,
  CATEGORIES,
  PRODUCTS_INITIAL,
  STOCK_ROWS,
  SALES_SEED,
};
