import type { HistoryRange } from '../../helpers/influxdb.js';
import {
    Controller,
    QueryParam,
    Get,
    OperationId,
    Route,
    Tags,
} from '@tsoa/runtime';
import {
    getConnection,
    getDERRealPower,
    getEnergize,
    getExportLimit,
    getGenerationLimit,
    getImportLimit,
    getLoadLimit,
    getLoadRealPower,
    getRealPowerSite,
} from '../services/dataService.js';

@Tags('data')
@Route('api/data')
export class DataController extends Controller {
    @Get('siteRealPower')
    @OperationId('siteRealPower')
    public siteRealPower(@QueryParam() range: HistoryRange = '24h') {
        return getRealPowerSite(range);
    }

    @Get('derRealPower')
    @OperationId('derRealPower')
    public derRealPower(@QueryParam() range: HistoryRange = '24h') {
        return getDERRealPower(range);
    }

    @Get('loadRealPower')
    @OperationId('loadRealPower')
    public loadRealPower(@QueryParam() range: HistoryRange = '24h') {
        return getLoadRealPower(range);
    }

    @Get('exportLimit')
    @OperationId('exportLimit')
    public exportLimit(@QueryParam() range: HistoryRange = '24h') {
        return getExportLimit(range);
    }

    @Get('generationLimit')
    @OperationId('generationLimit')
    public generationLimit(@QueryParam() range: HistoryRange = '24h') {
        return getGenerationLimit(range);
    }

    @Get('importLimit')
    @OperationId('importLimit')
    public importLimit(@QueryParam() range: HistoryRange = '24h') {
        return getImportLimit(range);
    }

    @Get('loadLimit')
    @OperationId('loadLimit')
    public loadLimit(@QueryParam() range: HistoryRange = '24h') {
        return getLoadLimit(range);
    }

    @Get('connection')
    @OperationId('connection')
    public connection(@QueryParam() range: HistoryRange = '24h') {
        return getConnection(range);
    }

    @Get('energize')
    @OperationId('energize')
    public energize(@QueryParam() range: HistoryRange = '24h') {
        return getEnergize(range);
    }
}
