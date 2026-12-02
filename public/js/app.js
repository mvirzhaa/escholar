// Konfirmasi aksi: <form data-confirm="Yakin?">
document.addEventListener('submit', function (e) {
  var f = e.target;
  var msg = f.getAttribute('data-confirm') || (e.submitter && e.submitter.getAttribute('data-confirm'));
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Pilih semua checkbox: <input type="checkbox" data-check-all="name">
document.addEventListener('change', function (e) {
  var name = e.target.getAttribute && e.target.getAttribute('data-check-all');
  if (!name) return;
  document.querySelectorAll('input[type=checkbox][name="' + name + '"]').forEach(function (c) { c.checked = e.target.checked; });
});

// Baris dinamis: tombol [data-add-row="#tbody"] menyalin <template data-row-for="#tbody">
document.addEventListener('click', function (e) {
  var add = e.target.closest('[data-add-row]');
  if (add) {
    var sel = add.getAttribute('data-add-row');
    var tpl = document.querySelector('template[data-row-for="' + sel + '"]');
    document.querySelector(sel).insertAdjacentHTML('beforeend', tpl.innerHTML);
    hitungTotal();
  }
  var del = e.target.closest('[data-del-row]');
  if (del) { del.closest('tr').remove(); hitungTotal(); }
});

// Total otomatis untuk input .jumlah-item -> #total-item
function hitungTotal() {
  var out = document.getElementById('total-item');
  if (!out) return;
  var t = 0;
  document.querySelectorAll('.jumlah-item').forEach(function (i) { t += Number(String(i.value).replace(/\./g, '')) || 0; });
  out.textContent = 'Rp ' + t.toLocaleString('id-ID');
  var ref = document.getElementById('total-ref');
  var sel = document.getElementById('selisih');
  if (ref && sel) {
    var s = Number(ref.getAttribute('data-value')) - t;
    sel.textContent = 'Rp ' + s.toLocaleString('id-ID');
    sel.className = s < 0 ? 'text-danger fw-semibold' : 'text-success fw-semibold';
  }
}
document.addEventListener('input', function (e) { if (e.target.classList.contains('jumlah-item')) hitungTotal(); });
document.addEventListener('DOMContentLoaded', hitungTotal);

// Palet grafik standar
window.PALET = ['#1f4e79', '#2e75b6', '#f59e0b', '#16a34a', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#64748b'];
window.rupiah = function (v) { return 'Rp ' + Number(v || 0).toLocaleString('id-ID'); };
