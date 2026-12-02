package com.karthikdocs.generation;

import java.time.Duration;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * app.generation.*: making PDF files from a template and rows of data, in the background.
 *
 * @param rendererUrl        the internal PDF renderer (renderer/server.mjs); never public
 * @param storageDir         where jobs keep their input and PDFs, in date folders (yyyy/mm/dd/job);
 *                           default: a folder in the temp directory (fine locally; set a volume in production)
 * @param maxRecords         documents per job
 * @param maxRequestBytes    one job's upload, uncompressed: page HTML of every record, styles, fonts, pictures
 * @param concurrency        PDFs rendered at the same time (match the renderer's CONCURRENCY)
 * @param workers            jobs worked on at the same time
 * @param maxPendingPerUser  queued or running jobs one person may have
 * @param pollInterval       how often the worker looks for queued jobs
 * @param renderTimeout      one PDF
 * @param keepResultsFor     a finished job's files are deleted after this (the job stays listed, as expired)
 * @param maxAttempts        a job interrupted by a restart is picked up again at most this many times
 * @param maxDataBytes       a data file (Excel, CSV, JSON) sent through the API
 * @param layoutTimeout      laying out one API job's documents on the server (all of its records)
 */
@ConfigurationProperties("app.generation")
public record GenerationProperties(
    @DefaultValue("http://localhost:3100") String rendererUrl,
    @DefaultValue("") String storageDir,
    @DefaultValue("500") int maxRecords,
    @DefaultValue("209715200") long maxRequestBytes,
    @DefaultValue("2") int concurrency,
    @DefaultValue("1") int workers,
    @DefaultValue("5") int maxPendingPerUser,
    @DefaultValue("3s") Duration pollInterval,
    @DefaultValue("90s") Duration renderTimeout,
    @DefaultValue("30d") Duration keepResultsFor,
    @DefaultValue("3") int maxAttempts,
    @DefaultValue("10485760") long maxDataBytes,
    @DefaultValue("10m") Duration layoutTimeout) {}
