import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Supplier, SupplierKind, Suppliers } from '../core/operations';
import { Field, formOpener } from './form-dialog';

/** Adds or corrects someone on the list; resolves to the saved supplier, or null when closed. */
export function supplierEditor(): (kind: SupplierKind, current?: Supplier) => Promise<Supplier | null> {
  const http = inject(HttpClient);
  const form = formOpener();
  return async (kind, current) => {
    let saved: Supplier | null = null;
    await form({
      title: current ? 'common.edit' : `suppliers.add_${kind}`,
      fields: [
        { name: 'name', label: 'common.name', value: current?.name, validators: [Validators.required, Validators.minLength(2)], wide: true },
        ...(kind === 'SUBCONTRACTOR' ? [{ name: 'service', label: 'money.service', value: current?.service, validators: [Validators.required] }] : []),
        { name: 'phone', label: 'profile.phone', value: current?.phone },
        { name: 'note', label: 'common.note', type: 'textarea', value: current?.note, wide: true },
      ],
      save: async (v) => {
        saved = await firstValueFrom(current ? http.patch<Supplier>(`/api/v1/suppliers/${current.id}`, v) : http.post<Supplier>('/api/v1/suppliers', { ...v, kind }));
      },
    });
    return saved;
  };
}

const label = (s: Supplier) => (s.service ? `${s.name} · ${s.service}` : s.name);

/** The field that chooses a supplier in an expense form, with a way to add one without leaving it. */
export function supplierField(): (kind: SupplierKind, currentId?: string | null) => Promise<Field> {
  const http = inject(HttpClient);
  const edit = supplierEditor();
  return async (kind, currentId) => {
    const { items } = await firstValueFrom(http.get<Suppliers>('/api/v1/suppliers'));
    const choices = items.filter((s) => s.kind === kind && (!s.archived || s.id === currentId)).sort((a, b) => a.name.localeCompare(b.name));
    return {
      name: 'supplierId', label: `suppliers.one_${kind}`, type: 'select', value: currentId ?? '', validators: [Validators.required], wide: true,
      options: choices.map((s) => ({ value: s.id, label: label(s) })),
      add: {
        label: `suppliers.add_${kind}`,
        run: async () => {
          const s = await edit(kind);
          return s && { value: s.id, label: label(s) };
        },
      },
    };
  };
}
