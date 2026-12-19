import { Controller, Get, OperationId, Route, Tags } from '@tsoa/runtime';
import {
    getCsipAusStatus,
    getCsipLimitSchedule,
} from '../services/csipAusService.js';

@Tags('csipAus')
@Route('api/csipAus')
export class CsipAusController extends Controller {
    /**
     * Get CSIP-AUS polling and DER program diagnostics, plus current and fallback site limits.
     **/
    @Get('status')
    @OperationId('csipAusStatus')
    public status() {
        return getCsipAusStatus();
    }

    @Get('exportLimitSchedule')
    @OperationId('exportLimitSchedule')
    public exportLimitSchedule() {
        return getCsipLimitSchedule('opModExpLimW');
    }

    @Get('generationLimitSchedule')
    @OperationId('generationLimitSchedule')
    public generationLimitSchedule() {
        return getCsipLimitSchedule('opModGenLimW');
    }

    @Get('importLimitSchedule')
    @OperationId('importLimitSchedule')
    public importLimitSchedule() {
        return getCsipLimitSchedule('opModImpLimW');
    }

    @Get('loadLimitSchedule')
    @OperationId('loadLimitSchedule')
    public loadLimitSchedule() {
        return getCsipLimitSchedule('opModLoadLimW');
    }

    @Get('connectionSchedule')
    @OperationId('connectionSchedule')
    public connectionSchedule() {
        return getCsipLimitSchedule('opModConnect');
    }

    @Get('energizeSchedule')
    @OperationId('energizeSchedule')
    public energizeSchedule() {
        return getCsipLimitSchedule('opModEnergize');
    }
}
