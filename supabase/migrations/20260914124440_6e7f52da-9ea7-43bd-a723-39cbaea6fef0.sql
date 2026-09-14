-- Lote 4: integridade referencial financeira e de estoque (CASCADE -> RESTRICT)
-- Rollback: recriar cada constraint com ON DELETE CASCADE.

-- FINANCEIRO
ALTER TABLE public.cash_movements DROP CONSTRAINT cash_movements_cash_register_id_fkey;
ALTER TABLE public.cash_movements ADD CONSTRAINT cash_movements_cash_register_id_fkey
  FOREIGN KEY (cash_register_id) REFERENCES public.cash_registers(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.commission_entries DROP CONSTRAINT commission_entries_professional_id_fkey;
ALTER TABLE public.commission_entries ADD CONSTRAINT commission_entries_professional_id_fkey
  FOREIGN KEY (professional_id) REFERENCES public.professionals(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.commission_rules DROP CONSTRAINT commission_rules_professional_id_fkey;
ALTER TABLE public.commission_rules ADD CONSTRAINT commission_rules_professional_id_fkey
  FOREIGN KEY (professional_id) REFERENCES public.professionals(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.professional_payouts DROP CONSTRAINT professional_payouts_professional_id_fkey;
ALTER TABLE public.professional_payouts ADD CONSTRAINT professional_payouts_professional_id_fkey
  FOREIGN KEY (professional_id) REFERENCES public.professionals(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.tiss_guide_items DROP CONSTRAINT tiss_guide_items_guide_id_fkey;
ALTER TABLE public.tiss_guide_items ADD CONSTRAINT tiss_guide_items_guide_id_fkey
  FOREIGN KEY (guide_id) REFERENCES public.tiss_guides(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.treatment_packages DROP CONSTRAINT treatment_packages_patient_id_fkey;
ALTER TABLE public.treatment_packages ADD CONSTRAINT treatment_packages_patient_id_fkey
  FOREIGN KEY (patient_id) REFERENCES public.patients(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- ESTOQUE
ALTER TABLE public.inventory_batches DROP CONSTRAINT inventory_batches_item_id_fkey;
ALTER TABLE public.inventory_batches ADD CONSTRAINT inventory_batches_item_id_fkey
  FOREIGN KEY (item_id) REFERENCES public.inventory_items(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.inventory_movements DROP CONSTRAINT inventory_movements_item_id_fkey;
ALTER TABLE public.inventory_movements ADD CONSTRAINT inventory_movements_item_id_fkey
  FOREIGN KEY (item_id) REFERENCES public.inventory_items(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.stock_movements DROP CONSTRAINT stock_movements_product_id_fkey;
ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.material_consumption DROP CONSTRAINT material_consumption_product_id_fkey;
ALTER TABLE public.material_consumption ADD CONSTRAINT material_consumption_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.inventory_kit_items DROP CONSTRAINT inventory_kit_items_item_id_fkey;
ALTER TABLE public.inventory_kit_items ADD CONSTRAINT inventory_kit_items_item_id_fkey
  FOREIGN KEY (item_id) REFERENCES public.inventory_items(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.product_kit_items DROP CONSTRAINT product_kit_items_product_id_fkey;
ALTER TABLE public.product_kit_items ADD CONSTRAINT product_kit_items_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.material_kit_items DROP CONSTRAINT material_kit_items_product_id_fkey;
ALTER TABLE public.material_kit_items ADD CONSTRAINT material_kit_items_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.procedure_consumption_templates DROP CONSTRAINT procedure_consumption_templates_item_id_fkey;
ALTER TABLE public.procedure_consumption_templates ADD CONSTRAINT procedure_consumption_templates_item_id_fkey
  FOREIGN KEY (item_id) REFERENCES public.inventory_items(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.procedure_materials DROP CONSTRAINT procedure_materials_product_id_fkey;
ALTER TABLE public.procedure_materials ADD CONSTRAINT procedure_materials_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.procedure_products DROP CONSTRAINT procedure_products_product_id_fkey;
ALTER TABLE public.procedure_products ADD CONSTRAINT procedure_products_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.procedure_kits DROP CONSTRAINT procedure_kits_product_kit_id_fkey;
ALTER TABLE public.procedure_kits ADD CONSTRAINT procedure_kits_product_kit_id_fkey
  FOREIGN KEY (product_kit_id) REFERENCES public.product_kits(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.procedure_product_kits DROP CONSTRAINT procedure_product_kits_product_kit_id_fkey;
ALTER TABLE public.procedure_product_kits ADD CONSTRAINT procedure_product_kits_product_kit_id_fkey
  FOREIGN KEY (product_kit_id) REFERENCES public.product_kits(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

ALTER TABLE public.procedure_consumption_kits DROP CONSTRAINT procedure_consumption_kits_kit_id_fkey;
ALTER TABLE public.procedure_consumption_kits ADD CONSTRAINT procedure_consumption_kits_kit_id_fkey
  FOREIGN KEY (kit_id) REFERENCES public.inventory_kits(id) ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;

-- Validação
ALTER TABLE public.cash_movements VALIDATE CONSTRAINT cash_movements_cash_register_id_fkey;
ALTER TABLE public.commission_entries VALIDATE CONSTRAINT commission_entries_professional_id_fkey;
ALTER TABLE public.commission_rules VALIDATE CONSTRAINT commission_rules_professional_id_fkey;
ALTER TABLE public.professional_payouts VALIDATE CONSTRAINT professional_payouts_professional_id_fkey;
ALTER TABLE public.tiss_guide_items VALIDATE CONSTRAINT tiss_guide_items_guide_id_fkey;
ALTER TABLE public.treatment_packages VALIDATE CONSTRAINT treatment_packages_patient_id_fkey;
ALTER TABLE public.inventory_batches VALIDATE CONSTRAINT inventory_batches_item_id_fkey;
ALTER TABLE public.inventory_movements VALIDATE CONSTRAINT inventory_movements_item_id_fkey;
ALTER TABLE public.stock_movements VALIDATE CONSTRAINT stock_movements_product_id_fkey;
ALTER TABLE public.material_consumption VALIDATE CONSTRAINT material_consumption_product_id_fkey;
ALTER TABLE public.inventory_kit_items VALIDATE CONSTRAINT inventory_kit_items_item_id_fkey;
ALTER TABLE public.product_kit_items VALIDATE CONSTRAINT product_kit_items_product_id_fkey;
ALTER TABLE public.material_kit_items VALIDATE CONSTRAINT material_kit_items_product_id_fkey;
ALTER TABLE public.procedure_consumption_templates VALIDATE CONSTRAINT procedure_consumption_templates_item_id_fkey;
ALTER TABLE public.procedure_materials VALIDATE CONSTRAINT procedure_materials_product_id_fkey;
ALTER TABLE public.procedure_products VALIDATE CONSTRAINT procedure_products_product_id_fkey;
ALTER TABLE public.procedure_kits VALIDATE CONSTRAINT procedure_kits_product_kit_id_fkey;
ALTER TABLE public.procedure_product_kits VALIDATE CONSTRAINT procedure_product_kits_product_kit_id_fkey;
ALTER TABLE public.procedure_consumption_kits VALIDATE CONSTRAINT procedure_consumption_kits_kit_id_fkey;