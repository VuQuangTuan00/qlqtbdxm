'use strict';

const BaseRepository = require('./base.repository');

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

class VehicleRepository extends BaseRepository {
  constructor() {
    super('vehicle');
  }

  // Override vì PK là vehicle_id, không phải id
  async findById(id) {
    const { rows } = await this.db.query(`
      SELECT v.*, vt.vehicle_type_name
      FROM vehicle v
      LEFT JOIN vehicle_type vt ON vt.vehicle_type_id = v.vehicle_type_id
      WHERE v.vehicle_id = $1
    `, [id]);
    return rows[0] || null;
  }

  async update(id, data) {
    const keys = Object.keys(data);
    if (!keys.length) return await this.findById(id);
    const set = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
    const values = [...Object.values(data), id];
    const { rows } = await this.db.query(
      `UPDATE vehicle SET ${set} WHERE vehicle_id = $${values.length} RETURNING *`,
      values
    );
    return rows[0] || null;
  }

  async delete(id) {
    const { rowCount } = await this.db.query(
      'DELETE FROM vehicle WHERE vehicle_id = $1', [id]
    );
    return rowCount > 0;
  }

  async exists(id) {
    return !!(await this.findById(id));
  }

  async findByName(name) {
    const { rows } = await this.db.query(`
      SELECT * FROM vehicle
      WHERE LOWER(LTRIM(RTRIM(vehicle_name))) = LOWER(LTRIM(RTRIM($1)))
      LIMIT 1
    `, [name]);
    return rows[0] || null;
  }

  async listWithStats({
    search = '',
    isActive = null,
    typeId = null,
    sort = 'updated',
    page = 1,
    pageSize = DEFAULT_PAGE_SIZE,
  } = {}) {
    const requestedPage = Number.isSafeInteger(Number(page)) && Number(page) > 0
      ? Number(page)
      : 1;
    const normalizedPageSize = Number.isSafeInteger(Number(pageSize)) && Number(pageSize) > 0
      ? Math.min(Number(pageSize), MAX_PAGE_SIZE)
      : DEFAULT_PAGE_SIZE;
    const conditions = ['1=1'];
    const params = [];
    let idx = 1;

    if (search) {
      conditions.push(`v.vehicle_name ILIKE $${idx}`);
      params.push(`%${search}%`);
      idx++;
    }
    if (isActive !== null) {
      conditions.push(`v.is_active = $${idx}`);
      params.push(isActive);
      idx++;
    }
    if (typeId === 'none') {
      conditions.push(`v.vehicle_type_id IS NULL`);
    } else if (typeId !== null) {
      conditions.push(`v.vehicle_type_id = $${idx}`);
      params.push(typeId);
      idx++;
    }

    const where   = conditions.join(' AND ');
    const { rows: countRows } = await this.db.query(
      `SELECT COUNT_BIG(*) AS total FROM vehicle v WHERE ${where}`,
      params
    );
    const total = Number(countRows[0]?.total || 0);
    const totalPages = Math.ceil(total / normalizedPageSize);
    const currentPage = Math.min(requestedPage, Math.max(totalPages, 1));
    if (!total) {
      return { items: [], total, page: currentPage, pageSize: normalizedPageSize, totalPages };
    }

    const offset = (currentPage - 1) * normalizedPageSize;
    const pageParams = [...params, offset, normalizedPageSize];
    const offsetParam = params.length + 1;
    const limitParam = params.length + 2;
    let sql;

    if (sort === 'newest' || sort === 'name') {
      const pageOrderBy = sort === 'newest'
        ? 'v.vehicle_id DESC'
        : 'v.vehicle_name ASC, v.vehicle_id ASC';
      const resultOrderBy = sort === 'newest'
        ? 'pv.vehicle_id DESC'
        : 'pv.vehicle_name ASC, pv.vehicle_id ASC';
      sql = `
        WITH paged_vehicles AS (
          SELECT v.*
          FROM vehicle v
          WHERE ${where}
          ORDER BY ${pageOrderBy}
          OFFSET $${offsetParam} ROWS FETCH NEXT $${limitParam} ROWS ONLY
        ),
        equipment_stats AS (
          SELECT e.vehicle_id, COUNT(*) AS equipment_count
          FROM equipments e
          INNER JOIN paged_vehicles pv ON pv.vehicle_id = e.vehicle_id
          GROUP BY e.vehicle_id
        ),
        tech_stats AS (
          SELECT vehicle_id,
            COUNT(*) AS maintenance_count,
            SUM(CASE WHEN tech_process_file_path IS NOT NULL THEN 1 ELSE 0 END) AS tech_file_count
          FROM tech_process_maintenance
          WHERE vehicle_id IN (SELECT vehicle_id FROM paged_vehicles)
          GROUP BY vehicle_id
        ),
        norm_stats AS (
          SELECT vehicle_id,
            COUNT(*) AS maintenance_count,
            SUM(CASE WHEN norm_ktkt_file_path IS NOT NULL THEN 1 ELSE 0 END) AS norm_file_count
          FROM norm_ktkt_maintenance
          WHERE vehicle_id IN (SELECT vehicle_id FROM paged_vehicles)
          GROUP BY vehicle_id
        )
        SELECT
          pv.vehicle_id, pv.vehicle_name, pv.img_name, pv.img_path,
          pv.is_active, pv.vehicle_type_id, pv.updated_at,
          vt.vehicle_type_name,
          ISNULL(es.equipment_count, 0) AS equipment_count,
          ISNULL(ts.maintenance_count, 0) + ISNULL(ns.maintenance_count, 0) AS maintenance_count,
          ISNULL(ts.tech_file_count, 0) AS tech_file_count,
          ISNULL(ns.norm_file_count, 0) AS norm_file_count
        FROM paged_vehicles pv
        LEFT JOIN vehicle_type vt ON vt.vehicle_type_id = pv.vehicle_type_id
        LEFT JOIN equipment_stats es ON es.vehicle_id = pv.vehicle_id
        LEFT JOIN tech_stats ts ON ts.vehicle_id = pv.vehicle_id
        LEFT JOIN norm_stats ns ON ns.vehicle_id = pv.vehicle_id
        ORDER BY ${resultOrderBy}
      `;
    } else {
      sql = `
        WITH filtered_vehicles AS (
          SELECT v.*
          FROM vehicle v
          WHERE ${where}
        ),
        equipment_stats AS (
          SELECT e.vehicle_id, COUNT(*) AS equipment_count
          FROM equipments e
          INNER JOIN filtered_vehicles fv ON fv.vehicle_id = e.vehicle_id
          GROUP BY e.vehicle_id
        ),
        tech_stats AS (
          SELECT t.vehicle_id,
            COUNT(*) AS maintenance_count,
            SUM(CASE WHEN t.tech_process_file_path IS NOT NULL THEN 1 ELSE 0 END) AS tech_file_count
          FROM tech_process_maintenance t
          INNER JOIN filtered_vehicles fv ON fv.vehicle_id = t.vehicle_id
          GROUP BY t.vehicle_id
        ),
        norm_stats AS (
          SELECT n.vehicle_id,
            COUNT(*) AS maintenance_count,
            SUM(CASE WHEN n.norm_ktkt_file_path IS NOT NULL THEN 1 ELSE 0 END) AS norm_file_count
          FROM norm_ktkt_maintenance n
          INNER JOIN filtered_vehicles fv ON fv.vehicle_id = n.vehicle_id
          GROUP BY n.vehicle_id
        ),
        scored_vehicles AS (
          SELECT fv.*,
            ISNULL(es.equipment_count, 0) AS equipment_count,
            ISNULL(ts.maintenance_count, 0) + ISNULL(ns.maintenance_count, 0) AS maintenance_count,
            ISNULL(ts.tech_file_count, 0) AS tech_file_count,
            ISNULL(ns.norm_file_count, 0) AS norm_file_count
          FROM filtered_vehicles fv
          LEFT JOIN equipment_stats es ON es.vehicle_id = fv.vehicle_id
          LEFT JOIN tech_stats ts ON ts.vehicle_id = fv.vehicle_id
          LEFT JOIN norm_stats ns ON ns.vehicle_id = fv.vehicle_id
        ),
        paged_vehicles AS (
          SELECT *
          FROM scored_vehicles
          ORDER BY (tech_file_count + norm_file_count) DESC, vehicle_name ASC, vehicle_id ASC
          OFFSET $${offsetParam} ROWS FETCH NEXT $${limitParam} ROWS ONLY
        )
        SELECT
          pv.vehicle_id, pv.vehicle_name, pv.img_name, pv.img_path,
          pv.is_active, pv.vehicle_type_id, pv.updated_at,
          vt.vehicle_type_name,
          pv.equipment_count, pv.maintenance_count, pv.tech_file_count, pv.norm_file_count
        FROM paged_vehicles pv
        LEFT JOIN vehicle_type vt ON vt.vehicle_type_id = pv.vehicle_type_id
        ORDER BY (pv.tech_file_count + pv.norm_file_count) DESC, pv.vehicle_name ASC, pv.vehicle_id ASC
      `;
    }

    const { rows } = await this.db.query(sql, pageParams);
    return {
      items: rows,
      total,
      page: currentPage,
      pageSize: normalizedPageSize,
      totalPages,
    };
  }

  async findByIdFull(id) {
    return this.findById(id);
  }

  async getEquipments(vehicleId) {
    const { rows } = await this.db.query(`
      SELECT e.*, un.unit_name
      FROM equipments e
      LEFT JOIN units un ON un.id = e.unit_id
      WHERE e.vehicle_id = $1
      ORDER BY e.equipment_code
    `, [vehicleId]);
    return rows;
  }
}

module.exports = new VehicleRepository();
